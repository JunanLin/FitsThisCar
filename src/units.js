/**
 * Unit handling.
 *
 * Everything inside the engine is in INCHES. Inches are the natural unit for
 * the primary use case ("a 28 inch suitcase"), and the vehicle cargo figures we
 * derive trunk geometry from are published in cubic feet. The API accepts and
 * returns a `units` field so the UI can work in centimetres without the engine
 * ever seeing them.
 */

export const IN_PER_CM = 1 / 2.54;
export const CU_IN_PER_CU_FT = 1728;

const TO_INCHES = {
  in: 1,
  inch: 1,
  inches: 1,
  '"': 1,
  ft: 12,
  feet: 12,
  cm: IN_PER_CM,
  centimeter: IN_PER_CM,
  centimetre: IN_PER_CM,
  mm: IN_PER_CM / 10,
  m: IN_PER_CM * 100,
};

/** Normalise a user-supplied unit name to one of `in` | `cm`. */
export function normaliseUnitSystem(units) {
  return String(units || 'in').toLowerCase().startsWith('c') ? 'cm' : 'in';
}

export function toInches(value, units = 'in') {
  const factor = TO_INCHES[String(units).toLowerCase()];
  if (factor === undefined) throw new Error(`Unknown unit: ${units}`);
  return value * factor;
}

export function fromInches(inches, units = 'in') {
  return normaliseUnitSystem(units) === 'cm' ? inches / IN_PER_CM : inches;
}

/**
 * Parse a length that may arrive as a bare number ("28") or as a string with a
 * unit suffix ("28in", "71 cm", `1.5'`). A bare number is interpreted in
 * `defaultUnits`, which is how the UI's global in/cm toggle takes effect.
 */
export function parseLength(input, defaultUnits = 'in') {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'number') {
    return Number.isFinite(input) ? toInches(input, defaultUnits) : null;
  }
  const text = String(input).trim().toLowerCase();
  const match = text.match(/^([0-9]*\.?[0-9]+)\s*([a-z"']*)$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  let unit = match[2];
  if (unit === "'") unit = 'ft';
  if (unit === '') unit = defaultUnits;
  const factor = TO_INCHES[unit];
  if (factor === undefined) return null;
  return value * factor;
}

export function cubicInchesToCubicFeet(cubicInches) {
  return cubicInches / CU_IN_PER_CU_FT;
}

export function cubicFeetToCubicInches(cubicFeet) {
  return cubicFeet * CU_IN_PER_CU_FT;
}

export function cubicInchesToLitres(cubicInches) {
  return cubicInches * 0.0163871;
}

/** Round for display without pretending to precision we do not have. */
export function round(value, decimals = 1) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
