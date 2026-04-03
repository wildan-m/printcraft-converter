const crypto = require('crypto');
const fetch = require('node-fetch');

/**
 * Verify the HMAC-SHA256 signature on an incoming Shopify webhook request.
 *
 * Shopify signs every webhook payload with the app's shared secret.
 * The signature is sent in the X-Shopify-Hmac-Sha256 header as a base64-encoded
 * HMAC digest of the raw request body.
 *
 * @param {Buffer|string} rawBody - The raw request body (must be the unparsed body)
 * @param {string} hmacHeader - Value of X-Shopify-Hmac-Sha256 header
 * @param {string} secret - Shopify API shared secret
 * @returns {boolean}
 */
function verifyHmac(rawBody, hmacHeader, secret) {
  if (!rawBody || !hmacHeader || !secret) {
    return false;
  }

  const computed = crypto
    .createHmac('sha256', secret)
    .update(rawBody, 'utf-8')
    .digest('base64');

  // Timing-safe comparison to prevent timing attacks
  try {
    return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(hmacHeader));
  } catch {
    return false;
  }
}

/**
 * Express middleware that verifies Shopify webhook HMAC signatures.
 * Must be applied BEFORE body-parser JSON parsing (needs raw body).
 *
 * Usage:
 *   app.post('/webhooks/shopify/*', express.raw({type: 'application/json'}), hmacMiddleware, handler);
 */
function hmacMiddleware(req, res, next) {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error('SHOPIFY_API_SECRET not configured');
    return res.status(500).json({ error: 'Webhook verification not configured' });
  }

  const hmacHeader = req.headers['x-shopify-hmac-sha256'];
  if (!hmacHeader) {
    return res.status(401).json({ error: 'Missing HMAC signature' });
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
  const valid = verifyHmac(rawBody, hmacHeader, secret);

  if (!valid) {
    return res.status(401).json({ error: 'Invalid HMAC signature' });
  }

  // Parse the raw body into JSON for downstream handlers
  if (Buffer.isBuffer(req.body)) {
    try {
      req.body = JSON.parse(req.body.toString('utf-8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
  }

  next();
}

/**
 * Extract customization artwork URLs from Shopify order data.
 *
 * Looks for artwork references in:
 * 1. Line item properties (customer-facing customization fields)
 * 2. Order note attributes
 * 3. Metafields on the order (if populated via API)
 *
 * @param {Object} orderData - Shopify order webhook payload
 * @returns {Array<{lineItemId: number, productId: number, artworkUrl: string, templateId: string}>}
 */
function extractArtworkFromOrder(orderData) {
  const artworks = [];

  if (!orderData || !orderData.line_items) {
    return artworks;
  }

  for (const item of orderData.line_items) {
    const properties = item.properties || [];

    // Look for artwork URL in line item properties
    // Common field names: _artwork_url, _design_file, artwork, custom_image
    const artworkProp = properties.find((p) =>
      ['_artwork_url', '_design_file', 'artwork', 'custom_image', 'artwork_url'].includes(
        p.name?.toLowerCase?.()
      )
    );

    // Look for product template mapping
    const templateProp = properties.find((p) =>
      ['_template', 'template', 'product_template'].includes(p.name?.toLowerCase?.())
    );

    if (artworkProp && artworkProp.value) {
      artworks.push({
        lineItemId: item.id,
        productId: item.product_id,
        artworkUrl: artworkProp.value,
        templateId: templateProp?.value || null,
      });
    }
  }

  // Also check order note_attributes for a global artwork upload
  if (orderData.note_attributes) {
    const globalArtwork = orderData.note_attributes.find((a) =>
      ['artwork_url', 'design_file'].includes(a.name?.toLowerCase?.())
    );

    if (globalArtwork && globalArtwork.value) {
      artworks.push({
        lineItemId: null,
        productId: null,
        artworkUrl: globalArtwork.value,
        templateId: null,
      });
    }
  }

  return artworks;
}

/**
 * Update an order's metafield with the processed SVG URL.
 * This links the production-ready file back to the Shopify order.
 *
 * @param {string} shopDomain - e.g., "mystore.myshopify.com"
 * @param {number} orderId - Shopify order ID
 * @param {string} svgUrl - URL of the processed SVG file
 * @param {string} accessToken - Shopify Admin API access token
 */
async function updateOrderMetafield(shopDomain, orderId, svgUrl, accessToken) {
  const metafieldPayload = {
    metafield: {
      namespace: 'printcraft',
      key: 'processed_svg_url',
      value: svgUrl,
      type: 'url',
    },
  };

  const response = await fetch(
    `https://${shopDomain}/admin/api/2024-01/orders/${orderId}/metafields.json`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': accessToken,
      },
      body: JSON.stringify(metafieldPayload),
    }
  );

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to update order metafield (${response.status}): ${text}`);
  }

  return response.json();
}

module.exports = {
  verifyHmac,
  hmacMiddleware,
  extractArtworkFromOrder,
  updateOrderMetafield,
};
