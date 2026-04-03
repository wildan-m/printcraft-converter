const {
  validate,
  parseSvgDimensions,
  extractStrokeWidths,
  countPathNodes,
  complexityScore,
  toMm,
  parseValueWithUnit,
} = require('../src/validator');

// ---------------------------------------------------------------------------
// Test template fixtures
// ---------------------------------------------------------------------------

const tshirtTemplate = {
  id: 'tshirt',
  name: 'T-Shirt',
  printZones: {
    front: { width: 305, height: 406, unit: 'mm' },
    back: { width: 305, height: 406, unit: 'mm' },
  },
  dpiRequirement: 300,
  minimumLineWeight: 0.25,
  maximumPathNodes: 15000,
  bleedMargin: 3,
};

const toteBagTemplate = {
  id: 'tote-bag',
  name: 'Tote Bag',
  printZones: {
    front: { width: 254, height: 305, unit: 'mm' },
  },
  dpiRequirement: 300,
  minimumLineWeight: 0.35,
  maximumPathNodes: 12000,
  bleedMargin: 5,
};

// ---------------------------------------------------------------------------
// SVG fixtures
// ---------------------------------------------------------------------------

function makeSvg({ width, height, unit, paths, strokeWidths, viewBox }) {
  let attrs = '';
  if (width && height) {
    const u = unit || 'mm';
    attrs += ` width="${width}${u}" height="${height}${u}"`;
  }
  if (viewBox) {
    attrs += ` viewBox="${viewBox}"`;
  }

  let body = '';
  if (paths) {
    body = paths
      .map((d, i) => {
        const sw = strokeWidths && strokeWidths[i] !== undefined ? strokeWidths[i] : null;
        const strokeAttr = sw !== null ? ` stroke="#000" stroke-width="${sw}"` : '';
        return `<path d="${d}"${strokeAttr} fill="none"/>`;
      })
      .join('\n');
  }

  return `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Unit conversion tests
// ---------------------------------------------------------------------------

describe('toMm', () => {
  test('mm passes through', () => {
    expect(toMm(10, 'mm')).toBe(10);
  });

  test('cm to mm', () => {
    expect(toMm(2, 'cm')).toBe(20);
  });

  test('inches to mm', () => {
    expect(toMm(1, 'in')).toBeCloseTo(25.4);
  });

  test('points to mm', () => {
    expect(toMm(72, 'pt')).toBeCloseTo(25.4, 0);
  });

  test('px to mm at 96 DPI', () => {
    expect(toMm(96, 'px')).toBeCloseTo(25.4);
  });

  test('default unit treated as px', () => {
    expect(toMm(96, '')).toBeCloseTo(25.4);
  });
});

describe('parseValueWithUnit', () => {
  test('number with mm unit', () => {
    expect(parseValueWithUnit('300mm')).toEqual({ value: 300, unit: 'mm' });
  });

  test('number with px unit', () => {
    expect(parseValueWithUnit('500px')).toEqual({ value: 500, unit: 'px' });
  });

  test('plain number', () => {
    expect(parseValueWithUnit('150')).toEqual({ value: 150, unit: '' });
  });

  test('decimal value', () => {
    expect(parseValueWithUnit('12.5in')).toEqual({ value: 12.5, unit: 'in' });
  });
});

// ---------------------------------------------------------------------------
// SVG dimension parsing
// ---------------------------------------------------------------------------

describe('parseSvgDimensions', () => {
  test('parses explicit width/height with mm units', () => {
    const svg = makeSvg({ width: 200, height: 300, unit: 'mm' });
    const dims = parseSvgDimensions(svg);
    expect(dims.width).toBeCloseTo(200);
    expect(dims.height).toBeCloseTo(300);
  });

  test('parses width/height with px units and converts to mm', () => {
    const svg = makeSvg({ width: 96, height: 96, unit: 'px' });
    const dims = parseSvgDimensions(svg);
    expect(dims.width).toBeCloseTo(25.4);
    expect(dims.height).toBeCloseTo(25.4);
  });

  test('falls back to viewBox when no width/height', () => {
    const svg = makeSvg({ viewBox: '0 0 500 700', paths: ['M0 0L100 100Z'] });
    const dims = parseSvgDimensions(svg);
    expect(dims.width).toBeGreaterThan(0);
    expect(dims.height).toBeGreaterThan(0);
  });

  test('returns zero dimensions for SVG with no size info', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1Z"/></svg>';
    const dims = parseSvgDimensions(svg);
    expect(dims.width).toBe(0);
    expect(dims.height).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Stroke width extraction
// ---------------------------------------------------------------------------

describe('extractStrokeWidths', () => {
  test('extracts stroke-width attributes', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M0 0L10 10Z', 'M5 5L20 20Z'],
      strokeWidths: ['0.5mm', '1mm'],
    });
    const widths = extractStrokeWidths(svg);
    expect(widths).toHaveLength(2);
    expect(widths[0]).toBeCloseTo(0.5);
    expect(widths[1]).toBeCloseTo(1.0);
  });

  test('extracts stroke-width from inline styles', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm">
      <path d="M0 0L10 10" style="stroke:#000;stroke-width:0.1mm;fill:none"/>
    </svg>`;
    const widths = extractStrokeWidths(svg);
    expect(widths).toHaveLength(1);
    expect(widths[0]).toBeCloseTo(0.1);
  });

  test('converts px stroke widths to mm', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M0 0L10 10Z'],
      strokeWidths: ['1px'],
    });
    const widths = extractStrokeWidths(svg);
    expect(widths).toHaveLength(1);
    // 1px at 96 DPI = 25.4/96 mm ≈ 0.2646mm
    expect(widths[0]).toBeCloseTo(25.4 / 96, 2);
  });

  test('returns empty array for SVG with no strokes', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M0 0L10 10Z'],
    });
    const widths = extractStrokeWidths(svg);
    expect(widths).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Path node counting
// ---------------------------------------------------------------------------

describe('countPathNodes', () => {
  test('counts commands in a simple path', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M0 0 L10 10 L20 0 Z'],
    });
    // M, L, L, Z = 4 nodes
    expect(countPathNodes(svg)).toBe(4);
  });

  test('counts commands across multiple paths', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z', 'M5 5 C10 10 20 20 30 30 Z'],
    });
    // Path 1: M, L, Z = 3; Path 2: M, C, Z = 3; Total = 6
    expect(countPathNodes(svg)).toBe(6);
  });

  test('handles curves and arcs', () => {
    const svg = makeSvg({
      width: 100,
      height: 100,
      unit: 'mm',
      paths: ['M10 80 Q95 10 180 80 T350 80 Z'],
    });
    // M, Q, T, Z = 4
    expect(countPathNodes(svg)).toBe(4);
  });

  test('returns 0 for SVG with no paths', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm"></svg>';
    expect(countPathNodes(svg)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Complexity scoring
// ---------------------------------------------------------------------------

describe('complexityScore', () => {
  test('returns 0 for empty artwork', () => {
    expect(complexityScore(0, 15000)).toBe(0);
  });

  test('returns 100 at exactly the maximum', () => {
    expect(complexityScore(15000, 15000)).toBe(100);
  });

  test('caps at 100 when exceeding maximum', () => {
    expect(complexityScore(30000, 15000)).toBe(100);
  });

  test('returns proportional score', () => {
    expect(complexityScore(7500, 15000)).toBe(50);
  });

  test('handles zero maxNodes gracefully', () => {
    expect(complexityScore(100, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Full validation: minimum stroke width
// ---------------------------------------------------------------------------

describe('validate — stroke width', () => {
  test('passes when all strokes meet minimum', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
      strokeWidths: ['0.5mm'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(true);
    const strokeIssues = [...result.errors, ...result.warnings].filter((i) =>
      i.code.startsWith('STROKE')
    );
    expect(strokeIssues).toHaveLength(0);
  });

  test('warns when strokes are thin but above half the minimum', () => {
    // tshirt minimum is 0.25mm; 0.15mm is above 0.125mm (half), so it's a warning
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
      strokeWidths: ['0.15mm'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(true);
    expect(result.warnings.some((w) => w.code === 'STROKE_THIN')).toBe(true);
  });

  test('errors when strokes are extremely thin (below half minimum)', () => {
    // tshirt minimum is 0.25mm; 0.1mm is below 0.125mm (half), so it's an error
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
      strokeWidths: ['0.1mm'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(false);
    expect(result.errors.some((e) => e.code === 'STROKE_TOO_THIN')).toBe(true);
  });

  test('applies tote bag minimum (0.35mm) correctly', () => {
    const svg = makeSvg({
      width: 200,
      height: 250,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
      strokeWidths: ['0.3mm'],
    });
    const result = validate(svg, toteBagTemplate, 'front');
    // 0.3 < 0.35 but >= 0.175 (half), so it should be a warning not an error
    expect(result.passed).toBe(true);
    expect(result.warnings.some((w) => w.code === 'STROKE_THIN')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Full validation: dimensions
// ---------------------------------------------------------------------------

describe('validate — dimensions', () => {
  test('passes when artwork fits within print zone plus bleed', () => {
    // tshirt front: 305 x 406mm, bleed 3mm => max 311 x 412mm
    const svg = makeSvg({
      width: 300,
      height: 400,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    const dimErrors = result.errors.filter((e) => e.code === 'DIMENSIONS_EXCEED');
    expect(dimErrors).toHaveLength(0);
  });

  test('errors when artwork exceeds print zone', () => {
    const svg = makeSvg({
      width: 400,
      height: 500,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(false);
    expect(result.errors.some((e) => e.code === 'DIMENSIONS_EXCEED')).toBe(true);
  });

  test('warns when dimensions cannot be determined', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10 Z"/></svg>';
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.warnings.some((w) => w.code === 'DIMENSIONS_UNKNOWN')).toBe(true);
  });

  test('allows artwork at exactly max dimensions (zone + bleed)', () => {
    // Exactly 311 x 412 (305+3*2 x 406+3*2)
    const svg = makeSvg({
      width: 311,
      height: 412,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    const dimErrors = result.errors.filter((e) => e.code === 'DIMENSIONS_EXCEED');
    expect(dimErrors).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Full validation: path complexity
// ---------------------------------------------------------------------------

describe('validate — path complexity', () => {
  test('passes with low path complexity', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 L20 0 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(true);
    expect(result.info.pathComplexity.score).toBeLessThan(75);
  });

  test('warns at high complexity (>75% of max)', () => {
    // Need >11250 nodes (75% of 15000) to trigger warning
    // Build a path with many commands
    const commands = ['M0 0'];
    for (let i = 0; i < 11500; i++) {
      commands.push(`L${i} ${i}`);
    }
    commands.push('Z');
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: [commands.join(' ')],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.warnings.some((w) => w.code === 'PATH_COMPLEX')).toBe(true);
  });

  test('errors when exceeding max nodes', () => {
    const commands = ['M0 0'];
    for (let i = 0; i < 15500; i++) {
      commands.push(`L${i} ${i}`);
    }
    commands.push('Z');
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: [commands.join(' ')],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(false);
    expect(result.errors.some((e) => e.code === 'PATH_TOO_COMPLEX')).toBe(true);
  });

  test('complexity score is included in info', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.info.pathComplexity).toBeDefined();
    expect(typeof result.info.pathComplexity.score).toBe('number');
    expect(typeof result.info.pathComplexity.nodeCount).toBe('number');
  });
});

// ---------------------------------------------------------------------------
// Full validation: empty SVG and missing paths
// ---------------------------------------------------------------------------

describe('validate — empty content', () => {
  test('errors on SVG with no paths', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm"></svg>';
    const result = validate(svg, tshirtTemplate, 'front');
    expect(result.passed).toBe(false);
    expect(result.errors.some((e) => e.code === 'NO_PATHS')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Full validation: invalid zone
// ---------------------------------------------------------------------------

describe('validate — zone selection', () => {
  test('errors on invalid zone name', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'pocket');
    expect(result.passed).toBe(false);
    expect(result.errors.some((e) => e.code === 'INVALID_ZONE')).toBe(true);
  });

  test('defaults to first zone when none specified', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate);
    expect(result.info.zone).toBe('front');
  });
});

// ---------------------------------------------------------------------------
// Full validation: structured result shape
// ---------------------------------------------------------------------------

describe('validate — result structure', () => {
  test('result has correct shape', () => {
    const svg = makeSvg({
      width: 200,
      height: 300,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
    });
    const result = validate(svg, tshirtTemplate, 'front');

    expect(result).toHaveProperty('passed');
    expect(result).toHaveProperty('errors');
    expect(result).toHaveProperty('warnings');
    expect(result).toHaveProperty('info');
    expect(Array.isArray(result.errors)).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(result.info).toHaveProperty('dimensions');
    expect(result.info).toHaveProperty('strokeWidths');
    expect(result.info).toHaveProperty('pathComplexity');
    expect(result.info).toHaveProperty('pathCount');
    expect(result.info).toHaveProperty('templateId');
    expect(result.info).toHaveProperty('zone');
  });

  test('each error/warning has code, message, and details', () => {
    const svg = makeSvg({
      width: 500,
      height: 500,
      unit: 'mm',
      paths: ['M0 0 L10 10 Z'],
      strokeWidths: ['0.05mm'],
    });
    const result = validate(svg, tshirtTemplate, 'front');

    for (const issue of [...result.errors, ...result.warnings]) {
      expect(issue).toHaveProperty('code');
      expect(issue).toHaveProperty('message');
      expect(issue).toHaveProperty('details');
      expect(typeof issue.code).toBe('string');
      expect(typeof issue.message).toBe('string');
    }
  });
});
