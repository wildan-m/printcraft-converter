const express = require('express');
const multer = require('multer');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const { convertToSvg, convertWithAutoThreshold, isSupportedFormat } = require('./converter');
const { validate } = require('./validator');
const { enhance } = require('./enhancer');
const { upload: s3Upload, getSignedDownloadUrl } = require('./storage');
const { hmacMiddleware, extractArtworkFromOrder } = require('./shopify-webhook');
const { loadTemplate, listTemplates } = require('./templates');

const app = express();

// In-memory job status tracking (swap for Redis/DB in production)
const jobs = new Map();

// Configure multer for file uploads
const storage = multer.memoryStorage();
const uploadMiddleware = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max
  fileFilter: (_req, file, cb) => {
    if (isSupportedFormat(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file format. Accepted: PNG, JPG, BMP`));
    }
  },
});

// JSON body parser for non-webhook routes
app.use(express.json());

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'printcraft-converter', timestamp: new Date().toISOString() });
});

// List available product templates
app.get('/api/templates', (_req, res) => {
  const ids = listTemplates();
  const templates = ids.map((id) => {
    try {
      return loadTemplate(id);
    } catch {
      return { id, error: 'Failed to load' };
    }
  });
  res.json({ templates });
});

/**
 * POST /api/upload
 *
 * Accept an image upload and run the full processing pipeline:
 *   enhance -> convert -> validate -> store
 *
 * Query params:
 *   - template: product template ID (default: "tshirt")
 *   - zone: print zone name (default: first zone in template)
 *   - autoThreshold: "true" to try multiple thresholds (slower, better results)
 *   - orderId: Shopify order ID for file organization
 *
 * Returns job ID immediately. Poll /api/status/:jobId for result.
 */
app.post('/api/upload', uploadMiddleware.single('artwork'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded. Send as multipart form field "artwork".' });
  }

  const jobId = uuidv4();
  const templateId = req.query.template || 'tshirt';
  const zoneName = req.query.zone || null;
  const autoThreshold = req.query.autoThreshold === 'true';
  const orderId = req.query.orderId || null;

  // Validate template exists
  let template;
  try {
    template = loadTemplate(templateId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  // Start processing asynchronously
  jobs.set(jobId, {
    status: 'processing',
    createdAt: new Date().toISOString(),
    templateId,
    originalFilename: req.file.originalname,
  });

  res.status(202).json({
    jobId,
    status: 'processing',
    statusUrl: `/api/status/${jobId}`,
  });

  // Run pipeline in background
  processPipeline(jobId, req.file.buffer, template, zoneName, autoThreshold, orderId).catch(
    (err) => {
      console.error(`Job ${jobId} failed:`, err);
      jobs.set(jobId, {
        ...jobs.get(jobId),
        status: 'failed',
        error: err.message,
        completedAt: new Date().toISOString(),
      });
    }
  );
});

/**
 * POST /api/validate
 *
 * Validate an existing SVG string against a product template.
 *
 * Body: { svg: "<svg>...</svg>", template: "tshirt", zone: "front" }
 */
app.post('/api/validate', (req, res) => {
  const { svg, template: templateId = 'tshirt', zone = null } = req.body;

  if (!svg) {
    return res.status(400).json({ error: 'Missing "svg" field in request body' });
  }

  let template;
  try {
    template = loadTemplate(templateId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const result = validate(svg, template, zone);
  res.json(result);
});

/**
 * POST /api/webhooks/shopify/order
 *
 * Shopify order creation webhook handler.
 * Receives order data, extracts artwork URLs from customization fields,
 * and triggers the conversion pipeline for each artwork.
 */
app.post(
  '/api/webhooks/shopify/order',
  express.raw({ type: 'application/json' }),
  hmacMiddleware,
  async (req, res) => {
    // Respond immediately — Shopify expects 200 within 5 seconds
    res.status(200).json({ received: true });

    const orderData = req.body;
    const artworks = extractArtworkFromOrder(orderData);

    if (artworks.length === 0) {
      console.log(`Order ${orderData.id}: no artwork customizations found, skipping`);
      return;
    }

    console.log(`Order ${orderData.id}: processing ${artworks.length} artwork(s)`);

    for (const artwork of artworks) {
      const jobId = uuidv4();
      jobs.set(jobId, {
        status: 'processing',
        createdAt: new Date().toISOString(),
        orderId: orderData.id,
        artworkUrl: artwork.artworkUrl,
      });

      try {
        // Download the artwork file
        const fetch = require('node-fetch');
        const response = await fetch(artwork.artworkUrl);
        if (!response.ok) {
          throw new Error(`Failed to download artwork: ${response.status}`);
        }
        const buffer = Buffer.from(await response.arrayBuffer());

        const templateId = artwork.templateId || 'tshirt';
        const template = loadTemplate(templateId);

        await processPipeline(jobId, buffer, template, null, true, String(orderData.id));
      } catch (err) {
        console.error(`Order ${orderData.id}, artwork job ${jobId} failed:`, err);
        jobs.set(jobId, {
          ...jobs.get(jobId),
          status: 'failed',
          error: err.message,
          completedAt: new Date().toISOString(),
        });
      }
    }
  }
);

/**
 * GET /api/status/:jobId
 *
 * Check processing status and retrieve results for a job.
 */
app.get('/api/status/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json({ jobId: req.params.jobId, ...job });
});

/**
 * Full processing pipeline: enhance -> convert -> validate -> store.
 */
async function processPipeline(jobId, inputBuffer, template, zoneName, autoThreshold, orderId) {
  const job = jobs.get(jobId) || {};

  // Step 1: Enhance
  job.status = 'enhancing';
  jobs.set(jobId, { ...job });

  const { buffer: enhancedBuffer, steps: enhanceSteps } = await enhance(inputBuffer);

  // Step 2: Convert
  job.status = 'converting';
  jobs.set(jobId, { ...job });

  let conversionResult;
  if (autoThreshold) {
    conversionResult = await convertWithAutoThreshold(enhancedBuffer);
  } else {
    conversionResult = await convertToSvg(enhancedBuffer);
  }

  const { svg, metadata } = conversionResult;

  // Step 3: Validate
  job.status = 'validating';
  jobs.set(jobId, { ...job });

  const validation = validate(svg, template, zoneName);

  // Step 4: Store (if S3 credentials are configured)
  let storageResult = null;
  job.status = 'storing';
  jobs.set(jobId, { ...job });

  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_ACCESS_KEY_ID !== 'your_aws_key') {
    try {
      storageResult = await s3Upload(svg, {
        orderId,
        metadata: {
          templateId: template.id,
          validationPassed: String(validation.passed),
          pathCount: String(metadata.pathCount),
        },
      });

      storageResult.signedUrl = await getSignedDownloadUrl(storageResult.key);
    } catch (err) {
      console.warn(`S3 upload failed for job ${jobId}: ${err.message}`);
      storageResult = { error: err.message };
    }
  }

  // Complete
  jobs.set(jobId, {
    ...job,
    status: 'completed',
    completedAt: new Date().toISOString(),
    result: {
      svg: svg.length > 100000 ? `[SVG too large to inline: ${svg.length} chars]` : svg,
      svgSize: svg.length,
      conversion: metadata,
      validation,
      storage: storageResult,
      enhancementSteps: enhanceSteps,
    },
  });
}

// Error handling middleware
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File too large. Maximum size is 25MB.' });
    }
    return res.status(400).json({ error: err.message });
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server if run directly
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`PrintCraft Converter running on port ${PORT}`);
    console.log(`Available templates: ${listTemplates().join(', ')}`);
  });
}

module.exports = app;
