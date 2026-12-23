// Checks for limiter options. Bad values must fail at startup: NaN, for example, would silently disable a limit.

export function requirePositiveInteger(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${name} must be a positive whole number, got ${describe(value)}`);
  }
  return value;
}

export function requirePositiveNumber(name, value) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive number, got ${describe(value)}`);
  }
  return value;
}

function describe(value) {
  return typeof value === 'string' ? `the string "${value}"` : String(value);
}
