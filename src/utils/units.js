/**
 * Unit formatting and parsing helpers (Imperial & Metric)
 */

/**
 * Formats a distance in meters as Feet & Inches (e.g., 3.77m -> 12' 4").
 * @param {number} meters - Distance in meters
 * @returns {string} Formatted string in feet and inches
 */
export function formatFeetInches(meters) {
  if (meters == null || Number.isNaN(meters)) return '0\' 0"';
  const totalInches = Math.round(meters * 39.3701);
  const absInches = Math.abs(totalInches);
  const feet = Math.floor(absInches / 12);
  const inches = absInches % 12;
  const sign = meters < 0 && absInches > 0 ? '-' : '';
  return `${sign}${feet}' ${inches}"`;
}

/**
 * Formats a distance in meters according to the selected unit system.
 * @param {number} meters - Distance in meters
 * @param {'imperial'|'metric'} [units='imperial'] - Display unit system
 * @returns {string}
 */
export function formatDistance(meters, units = 'imperial') {
  if (units === 'metric') {
    if (meters == null || Number.isNaN(meters)) return '0.00 m';
    const abs = Math.abs(meters);
    if (abs > 0 && abs < 1) {
      return `${Math.round(meters * 100)} cm`;
    }
    return `${meters.toFixed(2)} m`;
  }
  return formatFeetInches(meters);
}

/**
 * Formats an area in square meters according to the selected unit system.
 * @param {number} sqMeters - Area in square meters
 * @param {'imperial'|'metric'} [units='imperial'] - Display unit system
 * @returns {string}
 */
export function formatArea(sqMeters, units = 'imperial') {
  if (sqMeters == null || Number.isNaN(sqMeters)) {
    return units === 'metric' ? '0.0 m²' : '0 sq ft';
  }
  if (units === 'metric') {
    return `${sqMeters.toFixed(1)} m²`;
  }
  return `${Math.round(sqMeters * 10.7639)} sq ft`;
}

/**
 * Parses a user-entered length string (e.g. "12' 6\"", "36\"", "3.5m", "250cm", or bare number)
 * into meters.
 * @param {string|number} rawInput
 * @param {'imperial'|'metric'} [units='imperial']
 * @returns {number|null}
 */
export function parseLengthInputMeters(rawInput, units = 'imperial') {
  const s = String(rawInput || '').trim().toLowerCase();
  if (!s) return null;

  const ftInMatch = s.match(/^(\d+(?:\.\d+)?)\s*['′ft]+\s*(?:(\d+(?:\.\d+)?)\s*["″in]*)?$/);
  if (ftInMatch) {
    const ft = parseFloat(ftInMatch[1]) || 0;
    const inches = parseFloat(ftInMatch[2] || '0') || 0;
    return (ft + inches / 12) * 0.3048;
  }

  const inOnlyMatch = s.match(/^(\d+(?:\.\d+)?)\s*(?:"|″|in)$/);
  if (inOnlyMatch) {
    return parseFloat(inOnlyMatch[1]) * 0.0254;
  }

  const cmMatch = s.match(/^(\d+(?:\.\d+)?)\s*cm$/);
  if (cmMatch) {
    return parseFloat(cmMatch[1]) * 0.01;
  }

  const mMatch = s.match(/^(\d+(?:\.\d+)?)\s*m$/);
  if (mMatch) {
    return parseFloat(mMatch[1]);
  }

  const numeric = parseFloat(s);
  if (!(numeric > 0)) return null;
  return units === 'metric' ? numeric : numeric * 0.3048;
}
