const fs = require('fs');
const path = require('path');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

/**
 * Load a product template by ID.
 * Templates define print zone dimensions, DPI requirements, minimum line weights,
 * and path complexity limits for each product type.
 */
function loadTemplate(templateId) {
  const filePath = path.join(TEMPLATES_DIR, `${templateId}.json`);

  if (!fs.existsSync(filePath)) {
    const available = listTemplates();
    throw new Error(
      `Template "${templateId}" not found. Available templates: ${available.join(', ')}`
    );
  }

  const raw = fs.readFileSync(filePath, 'utf-8');
  const template = JSON.parse(raw);

  validateTemplateSchema(template);
  return template;
}

/**
 * List all available template IDs by scanning the templates directory.
 */
function listTemplates() {
  if (!fs.existsSync(TEMPLATES_DIR)) {
    return [];
  }

  return fs
    .readdirSync(TEMPLATES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace('.json', ''));
}

/**
 * Load all templates and return them keyed by ID.
 */
function loadAllTemplates() {
  const ids = listTemplates();
  const templates = {};

  for (const id of ids) {
    templates[id] = loadTemplate(id);
  }

  return templates;
}

/**
 * Get the print zone spec for a given template and zone name.
 * Returns the zone dimensions or throws if zone doesn't exist.
 */
function getPrintZone(templateId, zoneName) {
  const template = loadTemplate(templateId);

  if (!template.printZones[zoneName]) {
    const zones = Object.keys(template.printZones);
    throw new Error(
      `Zone "${zoneName}" not found in template "${templateId}". Available zones: ${zones.join(', ')}`
    );
  }

  return {
    ...template.printZones[zoneName],
    minimumLineWeight: template.minimumLineWeight,
    maximumPathNodes: template.maximumPathNodes,
    dpiRequirement: template.dpiRequirement,
    bleedMargin: template.bleedMargin,
  };
}

/**
 * Validate that a template object has all required fields.
 */
function validateTemplateSchema(template) {
  const required = [
    'id',
    'name',
    'printZones',
    'dpiRequirement',
    'minimumLineWeight',
    'maximumPathNodes',
  ];

  for (const field of required) {
    if (template[field] === undefined) {
      throw new Error(`Template missing required field: "${field}"`);
    }
  }

  if (typeof template.printZones !== 'object' || Object.keys(template.printZones).length === 0) {
    throw new Error('Template must define at least one print zone');
  }

  for (const [zoneName, zone] of Object.entries(template.printZones)) {
    if (!zone.width || !zone.height) {
      throw new Error(`Print zone "${zoneName}" must have width and height`);
    }
  }
}

module.exports = {
  loadTemplate,
  listTemplates,
  loadAllTemplates,
  getPrintZone,
  validateTemplateSchema,
};
