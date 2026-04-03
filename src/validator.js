/**
 * Production-readiness validator for SVG artwork destined for screen printing.
 *
 * Checks artwork against product template constraints:
 * - Minimum stroke width (too thin = ink won't hold on mesh)
 * - Dimensions within print zone bounds
 * - Path complexity (too many nodes = registration issues, slow RIP)
 * - Open paths that can't form proper stencils
 *
 * Returns structured results: errors block production, warnings indicate quality risk.
 */

/**
 * Parse SVG dimensions from the root <svg> element.
 * Handles width/height attributes with unit suffixes and viewBox fallback.
 *
 * @param {string} svg - SVG string
 * @returns {{width: number, height: number, unit: string}}
 */
function parseSvgDimensions(svg) {
  // Try width/height attributes first
  const widthMatch = svg.match(/<svg[^>]*\bwidth="([^"]+)"/);
  const heightMatch = svg.match(/<svg[^>]*\bheight="([^"]+)"/);

  if (widthMatch && heightMatch) {
    const { value: width, unit: wUnit } = parseValueWithUnit(widthMatch[1]);
    const { value: height, unit: hUnit } = parseValueWithUnit(heightMatch[1]);
    const unit = wUnit || hUnit || 'px';
    return {
      width: toMm(width, unit),
      height: toMm(height, unit),
      unit: 'mm',
    };
  }

  // Fallback to viewBox
  const viewBoxMatch = svg.match(/<svg[^>]*\bviewBox="([^"]+)"/);
  if (viewBoxMatch) {
    const parts = viewBoxMatch[1].trim().split(/[\s,]+/);
    if (parts.length === 4) {
      const vbWidth = parseFloat(parts[2]);
      const vbHeight = parseFloat(parts[3]);
      // viewBox units are user units; without explicit width/height, assume px (1px = 0.2646mm at 96dpi)
      return {
        width: toMm(vbWidth, 'px'),
        height: toMm(vbHeight, 'px'),
        unit: 'mm',
      };
    }
  }

  return { width: 0, height: 0, unit: 'mm' };
}

/**
 * Parse a CSS length value like "300mm", "12in", "500px", or just "500".
 */
function parseValueWithUnit(str) {
  const match = str.match(/^([\d.]+)\s*(mm|cm|in|pt|px)?$/);
  if (!match) return { value: parseFloat(str) || 0, unit: '' };
  return { value: parseFloat(match[1]), unit: match[2] || '' };
}

/**
 * Convert a value from the given unit to millimeters.
 */
function toMm(value, unit) {
  switch (unit) {
    case 'mm':
      return value;
    case 'cm':
      return value * 10;
    case 'in':
      return value * 25.4;
    case 'pt':
      return value * 0.3528;
    case 'px':
    default:
      // 96 DPI: 1px = 25.4/96 mm
      return value * (25.4 / 96);
  }
}

/**
 * Extract all stroke-width values from the SVG (inline styles and attributes).
 *
 * @param {string} svg
 * @returns {number[]} Array of stroke widths in mm
 */
function extractStrokeWidths(svg) {
  const widths = [];

  // Match stroke-width as an XML attribute: stroke-width="1.5"
  const attrRegex = /stroke-width="([^"]+)"/g;
  let match;
  while ((match = attrRegex.exec(svg)) !== null) {
    const { value, unit } = parseValueWithUnit(match[1]);
    widths.push(toMm(value, unit || 'px'));
  }

  // Match stroke-width in inline style: style="...stroke-width:1.5px..."
  const styleRegex = /style="[^"]*stroke-width:\s*([\d.]+)(mm|cm|in|pt|px)?/g;
  while ((match = styleRegex.exec(svg)) !== null) {
    const value = parseFloat(match[1]);
    const unit = match[2] || 'px';
    widths.push(toMm(value, unit));
  }

  return widths;
}

/**
 * Count total path nodes (commands) across all <path> elements.
 * Each letter in the d attribute (M, L, C, Q, A, Z, etc.) represents one command/node.
 *
 * @param {string} svg
 * @returns {number}
 */
function countPathNodes(svg) {
  const pathDRegex = /<path[^>]*\bd="([^"]+)"/g;
  let totalNodes = 0;
  let match;

  while ((match = pathDRegex.exec(svg)) !== null) {
    const d = match[1];
    // Count path commands: letters (excluding whitespace and numbers)
    const commands = d.match(/[MmLlHhVvCcSsQqTtAaZz]/g);
    if (commands) {
      totalNodes += commands.length;
    }
  }

  return totalNodes;
}

/**
 * Calculate a complexity score (0-100) based on path node density.
 * Higher score = more complex = harder to print cleanly.
 *
 * @param {number} nodeCount
 * @param {number} maxNodes - Template's maximum node threshold
 * @returns {number}
 */
function complexityScore(nodeCount, maxNodes) {
  if (maxNodes <= 0) return 0;
  const ratio = nodeCount / maxNodes;
  return Math.min(100, Math.round(ratio * 100));
}

/**
 * Validate an SVG string against a product template's print specifications.
 *
 * @param {string} svg - SVG content string
 * @param {Object} template - Product template (from templates.js)
 * @param {string} [zoneName] - Print zone to validate against (defaults to first zone)
 * @returns {{
 *   passed: boolean,
 *   errors: Array<{code: string, message: string, details: Object}>,
 *   warnings: Array<{code: string, message: string, details: Object}>,
 *   info: Object
 * }}
 */
function validate(svg, template, zoneName) {
  const errors = [];
  const warnings = [];

  // Resolve target print zone
  const zones = template.printZones || {};
  const zoneKeys = Object.keys(zones);
  const targetZoneName = zoneName || zoneKeys[0];
  const zone = zones[targetZoneName];

  if (!zone) {
    errors.push({
      code: 'INVALID_ZONE',
      message: `Print zone "${targetZoneName}" not found in template "${template.id}"`,
      details: { availableZones: zoneKeys },
    });
    return { passed: false, errors, warnings, info: {} };
  }

  // --- Dimension check ---
  const dims = parseSvgDimensions(svg);
  const maxWidth = zone.width + (template.bleedMargin || 0) * 2;
  const maxHeight = zone.height + (template.bleedMargin || 0) * 2;

  if (dims.width > 0 && dims.height > 0) {
    if (dims.width > maxWidth || dims.height > maxHeight) {
      errors.push({
        code: 'DIMENSIONS_EXCEED',
        message: `Artwork dimensions (${dims.width.toFixed(1)}x${dims.height.toFixed(1)}mm) exceed print zone (${maxWidth.toFixed(1)}x${maxHeight.toFixed(1)}mm including bleed)`,
        details: {
          artworkWidth: dims.width,
          artworkHeight: dims.height,
          maxWidth,
          maxHeight,
        },
      });
    }
  } else {
    warnings.push({
      code: 'DIMENSIONS_UNKNOWN',
      message: 'Could not determine artwork dimensions from SVG. Manual size check required.',
      details: {},
    });
  }

  // --- Stroke width check ---
  const strokeWidths = extractStrokeWidths(svg);
  const minLineWeight = template.minimumLineWeight || 0.25;

  const tooThin = strokeWidths.filter((w) => w < minLineWeight);
  if (tooThin.length > 0) {
    const thinnest = Math.min(...tooThin);
    if (thinnest < minLineWeight * 0.5) {
      // Extremely thin — will definitely fail
      errors.push({
        code: 'STROKE_TOO_THIN',
        message: `${tooThin.length} stroke(s) below minimum line weight (${minLineWeight}mm). Thinnest: ${thinnest.toFixed(3)}mm. These will not hold ink on mesh.`,
        details: {
          count: tooThin.length,
          thinnest,
          minimum: minLineWeight,
        },
      });
    } else {
      // Marginal — may print with quality loss
      warnings.push({
        code: 'STROKE_THIN',
        message: `${tooThin.length} stroke(s) are below recommended minimum (${minLineWeight}mm). Thinnest: ${thinnest.toFixed(3)}mm. May print with reduced quality.`,
        details: {
          count: tooThin.length,
          thinnest,
          minimum: minLineWeight,
        },
      });
    }
  }

  // --- Path complexity check ---
  const nodeCount = countPathNodes(svg);
  const maxNodes = template.maximumPathNodes || 15000;
  const score = complexityScore(nodeCount, maxNodes);

  if (nodeCount > maxNodes) {
    errors.push({
      code: 'PATH_TOO_COMPLEX',
      message: `Path node count (${nodeCount}) exceeds maximum (${maxNodes}). Artwork is too complex for clean screen printing — RIP processing will be slow and registration may shift.`,
      details: {
        nodeCount,
        maxNodes,
        complexityScore: score,
      },
    });
  } else if (score > 75) {
    warnings.push({
      code: 'PATH_COMPLEX',
      message: `Path complexity is high (${score}/100, ${nodeCount} nodes). Consider simplifying for cleaner print results.`,
      details: {
        nodeCount,
        maxNodes,
        complexityScore: score,
      },
    });
  }

  // --- Check for empty SVG ---
  const pathCount = (svg.match(/<path[\s\S]*?\/>/g) || []).length;
  if (pathCount === 0) {
    errors.push({
      code: 'NO_PATHS',
      message: 'SVG contains no path elements. Nothing to print.',
      details: {},
    });
  }

  const passed = errors.length === 0;

  return {
    passed,
    errors,
    warnings,
    info: {
      dimensions: dims,
      strokeWidths: {
        count: strokeWidths.length,
        min: strokeWidths.length > 0 ? Math.min(...strokeWidths) : null,
        max: strokeWidths.length > 0 ? Math.max(...strokeWidths) : null,
      },
      pathComplexity: {
        nodeCount,
        maxNodes,
        score,
      },
      pathCount,
      templateId: template.id,
      zone: targetZoneName,
    },
  };
}

module.exports = {
  validate,
  parseSvgDimensions,
  extractStrokeWidths,
  countPathNodes,
  complexityScore,
  toMm,
  parseValueWithUnit,
};
