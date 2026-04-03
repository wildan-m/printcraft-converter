const potrace = require('potrace');
const sharp = require('sharp');
const path = require('path');

/**
 * Default tracing parameters tuned for screen printing artwork.
 *
 * - threshold: auto-threshold (POTRACE_THRESHOLD_AUTO = -1) selects the midpoint.
 *   For screen printing, explicit thresholds (e.g. 128) give more predictable separations.
 * - turdSize: suppress speckles smaller than this many pixels. Screen printing can't
 *   reproduce tiny isolated dots, so we filter aggressively.
 * - turnPolicy: controls how ambiguous turns are resolved. "minority" keeps thin features.
 * - optTolerance: curve optimization tolerance. Lower = more faithful, higher = smoother.
 */
const DEFAULT_OPTIONS = {
  threshold: 128,
  turdSize: 15,
  turnPolicy: potrace.Potrace.TURNPOLICY_MINORITY,
  optTolerance: 0.2,
  color: '#000000',
  background: 'transparent',
};

/**
 * Supported input formats and their MIME types.
 */
const SUPPORTED_FORMATS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
};

/**
 * Convert a raster image buffer to SVG using potrace tracing.
 *
 * @param {Buffer} inputBuffer - Raw image file data (PNG, JPG, or BMP)
 * @param {Object} options - Override default tracing parameters
 * @param {number} [options.threshold] - Luminance threshold (0-255), or -1 for auto
 * @param {number} [options.turdSize] - Speckle suppression size in pixels
 * @param {string} [options.turnPolicy] - Potrace turn policy
 * @param {number} [options.optTolerance] - Curve optimization tolerance
 * @returns {Promise<{svg: string, metadata: Object}>}
 */
async function convertToSvg(inputBuffer, options = {}) {
  const mergedOptions = { ...DEFAULT_OPTIONS, ...options };

  // Pre-process with sharp: convert to greyscale, normalize contrast,
  // and output as PNG (potrace needs a lossless bitmap input).
  const processed = await sharp(inputBuffer)
    .greyscale()
    .normalize()
    .png()
    .toBuffer({ resolveWithObject: true });

  const { width, height } = processed.info;

  const svg = await trace(processed.data, mergedOptions);

  const pathCount = countSvgPaths(svg);

  return {
    svg,
    metadata: {
      sourceWidth: width,
      sourceHeight: height,
      pathCount,
      threshold: mergedOptions.threshold,
      turdSize: mergedOptions.turdSize,
      optTolerance: mergedOptions.optTolerance,
    },
  };
}

/**
 * Run potrace on a PNG buffer. Returns the SVG string.
 */
function trace(pngBuffer, options) {
  return new Promise((resolve, reject) => {
    potrace.trace(pngBuffer, options, (err, svg) => {
      if (err) {
        reject(new Error(`Potrace tracing failed: ${err.message}`));
        return;
      }
      resolve(svg);
    });
  });
}

/**
 * Convert raster to SVG with multiple threshold passes and return the best result.
 * Useful when the optimal threshold is unknown — tries several values and picks
 * the one producing the most balanced path count (not too sparse, not too noisy).
 *
 * @param {Buffer} inputBuffer - Raw image data
 * @param {Object} options - Base tracing options (threshold will be overridden per pass)
 * @returns {Promise<{svg: string, metadata: Object, selectedThreshold: number}>}
 */
async function convertWithAutoThreshold(inputBuffer, options = {}) {
  const thresholds = [64, 96, 128, 160, 192];
  const results = [];

  for (const threshold of thresholds) {
    const result = await convertToSvg(inputBuffer, { ...options, threshold });
    results.push({ ...result, threshold });
  }

  // Score each result: penalize both too few paths (lost detail) and too many (noise).
  // The sweet spot is product-specific, but a general heuristic works for most artwork.
  const scored = results.map((r) => {
    const count = r.metadata.pathCount;
    // Ideal range: 10-500 paths for typical screen print artwork
    let score;
    if (count < 5) {
      score = count * 20; // heavily penalize near-empty results
    } else if (count <= 500) {
      score = 1000 - Math.abs(count - 100); // prefer moderate complexity
    } else {
      score = 1000 - (count - 500) * 2; // penalize excessive complexity
    }
    return { ...r, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  return {
    svg: best.svg,
    metadata: best.metadata,
    selectedThreshold: best.threshold,
  };
}

/**
 * Count the number of <path> elements in an SVG string.
 */
function countSvgPaths(svg) {
  const matches = svg.match(/<path[\s\S]*?\/>/g);
  return matches ? matches.length : 0;
}

/**
 * Validate that a file extension is a supported input format.
 */
function isSupportedFormat(filename) {
  const ext = path.extname(filename).toLowerCase();
  return ext in SUPPORTED_FORMATS;
}

module.exports = {
  convertToSvg,
  convertWithAutoThreshold,
  countSvgPaths,
  isSupportedFormat,
  SUPPORTED_FORMATS,
  DEFAULT_OPTIONS,
};
