const sharp = require('sharp');
const fetch = require('node-fetch');
const { FormData } = require('node-fetch');

const STABILITY_API_BASE = 'https://api.stability.ai/v1';

/**
 * Enhance an image for better vectorization results.
 *
 * Pipeline:
 * 1. If Stability AI key is available: run AI-based enhancement (edge sharpening,
 *    contrast boost, background removal)
 * 2. Always run local sharp-based preprocessing as a final step
 *
 * The goal is to produce a high-contrast, clean-edged image that traces well
 * with potrace. Screen printing artwork benefits from strong black/white separation
 * and minimal gradients.
 *
 * @param {Buffer} inputBuffer - Original image data
 * @param {Object} options
 * @param {boolean} [options.removeBackground=true] - Attempt background removal
 * @param {boolean} [options.enhanceEdges=true] - Sharpen edges for cleaner tracing
 * @param {number} [options.contrastMultiplier=1.5] - Contrast boost factor
 * @returns {Promise<{buffer: Buffer, steps: string[]}>}
 */
async function enhance(inputBuffer, options = {}) {
  const {
    removeBackground = true,
    enhanceEdges = true,
    contrastMultiplier = 1.5,
  } = options;

  const steps = [];
  let buffer = inputBuffer;

  // Attempt AI-based enhancement if API key is configured
  const apiKey = process.env.STABILITY_API_KEY;
  if (apiKey && apiKey !== 'your_stability_api_key') {
    try {
      if (removeBackground) {
        buffer = await stabilityRemoveBackground(buffer, apiKey);
        steps.push('ai_background_removal');
      }

      if (enhanceEdges) {
        buffer = await stabilityUpscaleAndSharpen(buffer, apiKey);
        steps.push('ai_edge_enhancement');
      }
    } catch (err) {
      // AI enhancement is best-effort. Log and fall back to local processing.
      console.warn(`Stability AI enhancement failed, falling back to local processing: ${err.message}`);
      steps.push('ai_fallback_local');
    }
  } else {
    steps.push('ai_skipped_no_key');
  }

  // Local sharp-based enhancement — always runs
  buffer = await localEnhance(buffer, { contrastMultiplier, enhanceEdges });
  steps.push('local_contrast_normalize');

  return { buffer, steps };
}

/**
 * Local image enhancement using sharp.
 * Boosts contrast, sharpens edges, and converts to greyscale for optimal tracing.
 */
async function localEnhance(buffer, options = {}) {
  const { contrastMultiplier = 1.5, enhanceEdges = true } = options;

  let pipeline = sharp(buffer);

  // Convert to greyscale — screen print separations are single-channel
  pipeline = pipeline.greyscale();

  // Normalize histogram to use full dynamic range
  pipeline = pipeline.normalize();

  // Boost contrast by adjusting the linear transform
  // sharp's linear(a, b) applies: output = input * a + b
  // We center the contrast boost around mid-grey (128)
  const offset = 128 * (1 - contrastMultiplier);
  pipeline = pipeline.linear(contrastMultiplier, offset);

  // Clamp to valid range
  pipeline = pipeline.toColourspace('b-w');

  if (enhanceEdges) {
    // Unsharp mask: radius 2, sigma 1, amount 1.5
    // This accentuates edges for cleaner potrace boundaries
    pipeline = pipeline.sharpen({ sigma: 1, m1: 1.5, m2: 0.7 });
  }

  return pipeline.png().toBuffer();
}

/**
 * Remove background using Stability AI's remove-background endpoint.
 */
async function stabilityRemoveBackground(buffer, apiKey) {
  const formData = new FormData();
  const blob = new Blob([buffer], { type: 'image/png' });
  formData.append('image', blob, 'input.png');
  formData.append('output_format', 'png');

  const response = await fetch(`${STABILITY_API_BASE}/generation/image-to-image/remove-background`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'image/png',
    },
    body: formData,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stability API remove-background failed (${response.status}): ${text}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

/**
 * Upscale and sharpen using Stability AI's image-to-image endpoint.
 * Uses a prompt that emphasizes clean line art for printing.
 */
async function stabilityUpscaleAndSharpen(buffer, apiKey) {
  const formData = new FormData();
  const blob = new Blob([buffer], { type: 'image/png' });
  formData.append('init_image', blob, 'input.png');
  formData.append('init_image_mode', 'IMAGE_STRENGTH');
  formData.append('image_strength', '0.35');
  formData.append('cfg_scale', '7');
  formData.append('samples', '1');
  formData.append('steps', '20');
  formData.append(
    'text_prompts[0][text]',
    'clean high-contrast black and white line art, sharp edges, no gradients, screen print ready'
  );
  formData.append('text_prompts[0][weight]', '1');

  const response = await fetch(
    `${STABILITY_API_BASE}/generation/stable-diffusion-xl-1024-v1-0/image-to-image`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'image/png',
      },
      body: formData,
    }
  );

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stability API image-to-image failed (${response.status}): ${text}`);
  }

  const json = await response.json();
  if (!json.artifacts || json.artifacts.length === 0) {
    throw new Error('Stability API returned no artifacts');
  }

  return Buffer.from(json.artifacts[0].base64, 'base64');
}

module.exports = {
  enhance,
  localEnhance,
};
