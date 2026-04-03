# PrintCraft Converter

Production artwork processing service that converts customer-uploaded raster images into production-ready SVG files for screen printing. Handles the full pipeline from upload through AI-enhanced preprocessing, raster-to-vector conversion, print-readiness validation, and cloud storage — with Shopify order webhook integration for automated processing.

## Architecture

```
Customer Upload
       │
       ▼
 ┌───────────┐     ┌──────────────┐     ┌────────────┐     ┌─────────┐
 │  Enhance   │────▶│   Convert    │────▶│  Validate   │────▶│  Store   │
 │ (AI + local)│    │ (potrace)    │     │ (print spec)│    │  (S3)   │
 └───────────┘     └──────────────┘     └────────────┘     └─────────┘
       │                  │                    │                  │
  Stability AI       Raster → SVG       Stroke width,       Signed URL
  background         path tracing       dimensions,         linked to
  removal,                              path complexity     Shopify order
  edge sharpening
```

### Pipeline Stages

1. **Enhance** — AI-powered image preprocessing via Stability AI (background removal, edge sharpening, contrast boost). Falls back to local sharp-based processing when the API is unavailable.

2. **Convert** — Bitmap-to-SVG tracing using potrace with parameters tuned for screen printing: aggressive speckle suppression, minority turn policy for preserving thin features, tight curve optimization. Supports auto-threshold mode that tests multiple values and selects the best result.

3. **Validate** — Checks the output SVG against product-specific print specifications: minimum stroke width (too thin = ink won't hold on mesh), dimensions within print zone bounds, path complexity scoring (too many nodes = slow RIP, registration drift).

4. **Store** — Uploads processed SVGs to S3, organized by order ID. Generates pre-signed download URLs and links them back to Shopify orders via metafields.

## API

### `POST /api/upload`

Upload a raster image and run the full processing pipeline.

**Content-Type:** `multipart/form-data`

| Field | Type | Description |
|-------|------|-------------|
| `artwork` | File | PNG, JPG, or BMP image (max 25MB) |

| Query Param | Default | Description |
|-------------|---------|-------------|
| `template` | `tshirt` | Product template ID |
| `zone` | First zone | Print zone within template |
| `autoThreshold` | `false` | Try multiple thresholds for best result |
| `orderId` | — | Shopify order ID for file organization |

**Response (202):**
```json
{
  "jobId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "processing",
  "statusUrl": "/api/status/550e8400-e29b-41d4-a716-446655440000"
}
```

### `POST /api/validate`

Validate an SVG string against a product template without processing.

**Content-Type:** `application/json`

```json
{
  "svg": "<svg>...</svg>",
  "template": "tshirt",
  "zone": "front"
}
```

**Response:**
```json
{
  "passed": true,
  "errors": [],
  "warnings": [
    {
      "code": "STROKE_THIN",
      "message": "2 stroke(s) are below recommended minimum...",
      "details": { "count": 2, "thinnest": 0.2, "minimum": 0.25 }
    }
  ],
  "info": {
    "dimensions": { "width": 200, "height": 300, "unit": "mm" },
    "pathComplexity": { "nodeCount": 342, "maxNodes": 15000, "score": 2 },
    "pathCount": 12,
    "templateId": "tshirt",
    "zone": "front"
  }
}
```

### `GET /api/status/:jobId`

Poll for job completion and retrieve results.

### `POST /api/webhooks/shopify/order`

Shopify order creation webhook. Automatically extracts artwork URLs from order line item properties and triggers the conversion pipeline. HMAC-verified using the Shopify shared secret.

Expected line item property names for artwork: `_artwork_url`, `_design_file`, `artwork`, `custom_image`, `artwork_url`.

### `GET /api/templates`

List all available product templates and their specifications.

## Product Templates

Templates define print specifications per product type. Each template includes:

- **Print zones** — Named regions with width/height in mm (e.g., front, back, sleeves)
- **Minimum line weight** — Thinnest stroke that will hold ink on the mesh/substrate
- **Maximum path nodes** — Complexity ceiling for clean printing and fast RIP
- **DPI requirement** — Minimum resolution for raster inputs
- **Bleed margin** — Extra space around the print zone

### Included Templates

| Template | Zones | Min Line Weight | Max Nodes | Bleed |
|----------|-------|----------------|-----------|-------|
| `tshirt` | front, back, leftSleeve, rightSleeve | 0.25mm | 15,000 | 3mm |
| `tote-bag` | front, back | 0.35mm | 12,000 | 5mm |
| `poster` | full, fullLarge | 0.20mm | 25,000 | 6mm |

Add custom templates by placing a JSON file in the `templates/` directory following the schema above.

## Validation Rules

The validator categorizes issues by severity:

**Errors** (will fail in production):
- `STROKE_TOO_THIN` — Strokes below 50% of minimum line weight
- `DIMENSIONS_EXCEED` — Artwork larger than print zone + bleed
- `PATH_TOO_COMPLEX` — Node count exceeds template maximum
- `NO_PATHS` — SVG contains nothing to print
- `INVALID_ZONE` — Requested print zone doesn't exist

**Warnings** (printable with quality risk):
- `STROKE_THIN` — Strokes below minimum but above 50% threshold
- `PATH_COMPLEX` — Complexity score above 75/100
- `DIMENSIONS_UNKNOWN` — SVG lacks explicit dimensions

## Setup

```bash
git clone https://github.com/<your-user>/printcraft-converter.git
cd printcraft-converter
npm install
cp .env.example .env
# Edit .env with your API keys
npm start
```

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Server port (default: 3000) |
| `STABILITY_API_KEY` | No | Stability AI key for image enhancement (graceful fallback without it) |
| `AWS_ACCESS_KEY_ID` | No | S3 storage (files returned inline without it) |
| `AWS_SECRET_ACCESS_KEY` | No | S3 storage |
| `S3_BUCKET` | No | S3 bucket name |
| `S3_REGION` | No | S3 region |
| `SHOPIFY_API_SECRET` | For webhooks | Shopify app shared secret for HMAC verification |

### Running Tests

```bash
npm test
```

## Conversion Parameters

The raster-to-vector converter exposes potrace parameters for tuning:

| Parameter | Default | Description |
|-----------|---------|-------------|
| `threshold` | 128 | Luminance cutoff (0-255). Lower = more black in output. |
| `turdSize` | 15 | Suppress speckles smaller than N pixels. Screen printing needs aggressive filtering. |
| `turnPolicy` | minority | How ambiguous path turns are resolved. "minority" preserves thin features. |
| `optTolerance` | 0.2 | Curve fitting tolerance. Lower = more faithful to source, higher = smoother curves. |

Auto-threshold mode (`autoThreshold=true`) tests values at 64, 96, 128, 160, and 192, scoring each result by path count heuristics to select the best separation.
