const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { v4: uuidv4 } = require('uuid');

/**
 * Create an S3 client from environment configuration.
 */
function createS3Client() {
  return new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  });
}

/**
 * Build the S3 object key for a processed file.
 * Organized as: orders/{orderId}/{timestamp}-{uuid}.{ext}
 * or: uploads/{timestamp}-{uuid}.{ext} for direct uploads without an order.
 */
function buildObjectKey(orderId, extension = 'svg') {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = uuidv4().slice(0, 8);

  if (orderId) {
    return `orders/${orderId}/${timestamp}-${id}.${extension}`;
  }
  return `uploads/${timestamp}-${id}.${extension}`;
}

/**
 * Upload a processed SVG (or any buffer) to S3.
 *
 * @param {Buffer|string} content - File content to upload
 * @param {Object} options
 * @param {string} [options.orderId] - Shopify order ID for path organization
 * @param {string} [options.extension='svg'] - File extension
 * @param {string} [options.contentType='image/svg+xml'] - MIME type
 * @param {Object} [options.metadata={}] - Custom S3 object metadata
 * @returns {Promise<{key: string, bucket: string, url: string}>}
 */
async function upload(content, options = {}) {
  const {
    orderId = null,
    extension = 'svg',
    contentType = 'image/svg+xml',
    metadata = {},
  } = options;

  const s3 = createS3Client();
  const bucket = process.env.S3_BUCKET || 'printcraft-uploads';
  const key = buildObjectKey(orderId, extension);

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: typeof content === 'string' ? Buffer.from(content, 'utf-8') : content,
    ContentType: contentType,
    Metadata: {
      ...metadata,
      processedAt: new Date().toISOString(),
      processor: 'printcraft-converter',
    },
  });

  await s3.send(command);

  return {
    key,
    bucket,
    url: `https://${bucket}.s3.${process.env.S3_REGION || 'us-east-1'}.amazonaws.com/${key}`,
  };
}

/**
 * Generate a pre-signed URL for downloading a processed file.
 * URL expires after the specified duration (default 1 hour).
 *
 * @param {string} key - S3 object key
 * @param {number} [expiresIn=3600] - URL expiry in seconds
 * @returns {Promise<string>}
 */
async function getSignedDownloadUrl(key, expiresIn = 3600) {
  const s3 = createS3Client();
  const bucket = process.env.S3_BUCKET || 'printcraft-uploads';

  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
  });

  return getSignedUrl(s3, command, { expiresIn });
}

module.exports = {
  upload,
  getSignedDownloadUrl,
  buildObjectKey,
  createS3Client,
};
