/**
 * Whether a value found by a presentation definition field's path satisfies its `filter`, a
 * JSON Schema. Covers the keywords verifiers use to pick a credential: type, const, enum,
 * pattern, contains, minimum and maximum.
 *
 * A filter for a single value (a string pattern, a const) is also met by an array that has a
 * matching item: verifiers often filter `$.type`, which is an array, with a string pattern.
 */
export function matchesFilter(value: unknown, filter?: JsonSchema): boolean {
  if (!filter) {
    return true;
  }
  if (Array.isArray(value) && expectsSingleValue(filter)) {
    return value.some(item => matchesFilter(item, filter));
  }
  if (filter.type !== undefined && !hasType(value, filter.type)) {
    return false;
  }
  if ('const' in filter && !isEqual(value, filter.const)) {
    return false;
  }
  if (filter.enum && !filter.enum.some(option => isEqual(value, option))) {
    return false;
  }
  if (filter.pattern !== undefined) {
    if (typeof value !== 'string' || !matchesPattern(value, filter.pattern)) {
      return false;
    }
  }
  if (filter.contains) {
    if (
      !Array.isArray(value) ||
      !value.some(item => matchesFilter(item, filter.contains))
    ) {
      return false;
    }
  }
  if (filter.minimum !== undefined) {
    if (typeof value !== 'number' || value < filter.minimum) {
      return false;
    }
  }
  if (filter.maximum !== undefined) {
    if (typeof value !== 'number' || value > filter.maximum) {
      return false;
    }
  }
  return true;
}

export interface JsonSchema {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  pattern?: string;
  contains?: JsonSchema;
  minimum?: number;
  maximum?: number;
}

function expectsSingleValue(filter: JsonSchema): boolean {
  return (
    filter.type !== 'array' &&
    filter.contains === undefined &&
    (filter.type !== undefined ||
      'const' in filter ||
      filter.enum !== undefined ||
      filter.pattern !== undefined)
  );
}

function hasType(value: unknown, type: string): boolean {
  switch (type) {
    case 'array':
      return Array.isArray(value);
    case 'object':
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
    case 'integer':
      return Number.isInteger(value);
    case 'null':
      return value === null;
    default:
      return typeof value === type;
  }
}

function isEqual(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// A pattern the wallet can't compile doesn't match, rather than throwing mid-share.
function matchesPattern(value: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return false;
  }
}
