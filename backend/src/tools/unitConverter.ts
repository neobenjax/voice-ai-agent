/**
 * Deterministic measurement & unit conversion engine.
 * Keeps math conversions 100% exact, offline, instant, and zero-web-search cost.
 */

export type UnitCategory = 'length' | 'mass' | 'temperature' | 'volume' | 'speed' | 'area' | 'data';

interface LinearUnitDef {
  canonical: string;
  label: string;
  category: Exclude<UnitCategory, 'temperature'>;
  /** Factor to convert 1 unit -> category base unit (m, g, ml, m/s, m2, bytes) */
  toBase: number;
  aliases: string[];
}

const LINEAR_UNITS: LinearUnitDef[] = [
  // Length (base: meter)
  { canonical: 'mm', label: 'millimeters', category: 'length', toBase: 0.001, aliases: ['mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres'] },
  { canonical: 'cm', label: 'centimeters', category: 'length', toBase: 0.01, aliases: ['cm', 'cms', 'centimeter', 'centimeters', 'centimetre', 'centimetres'] },
  { canonical: 'm', label: 'meters', category: 'length', toBase: 1, aliases: ['m', 'meter', 'meters', 'metre', 'metres'] },
  { canonical: 'km', label: 'kilometers', category: 'length', toBase: 1000, aliases: ['km', 'kms', 'kilometer', 'kilometers', 'kilometre', 'kilometres'] },
  { canonical: 'in', label: 'inches', category: 'length', toBase: 0.0254, aliases: ['in', 'ins', 'inch', 'inches', '"'] },
  { canonical: 'ft', label: 'feet', category: 'length', toBase: 0.3048, aliases: ['ft', 'foot', 'feet', "'"] },
  { canonical: 'yd', label: 'yards', category: 'length', toBase: 0.9144, aliases: ['yd', 'yds', 'yard', 'yards'] },
  { canonical: 'mi', label: 'miles', category: 'length', toBase: 1609.344, aliases: ['mi', 'mile', 'miles'] },

  // Mass / Weight (base: gram)
  { canonical: 'mg', label: 'milligrams', category: 'mass', toBase: 0.001, aliases: ['mg', 'milligram', 'milligrams'] },
  { canonical: 'g', label: 'grams', category: 'mass', toBase: 1, aliases: ['g', 'gm', 'gms', 'gram', 'grams'] },
  { canonical: 'kg', label: 'kilograms', category: 'mass', toBase: 1000, aliases: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'] },
  { canonical: 'oz', label: 'ounces', category: 'mass', toBase: 28.349523125, aliases: ['oz', 'ounce', 'ounces'] },
  { canonical: 'lb', label: 'pounds', category: 'mass', toBase: 453.59237, aliases: ['lb', 'lbs', 'pound', 'pounds'] },
  { canonical: 'st', label: 'stone', category: 'mass', toBase: 6350.29318, aliases: ['st', 'stone', 'stones'] },

  // Volume (base: milliliter)
  { canonical: 'ml', label: 'milliliters', category: 'volume', toBase: 1, aliases: ['ml', 'mls', 'milliliter', 'milliliters', 'millilitre', 'millilitres'] },
  { canonical: 'l', label: 'liters', category: 'volume', toBase: 1000, aliases: ['l', 'liter', 'liters', 'litre', 'litres'] },
  { canonical: 'tsp', label: 'teaspoons', category: 'volume', toBase: 4.92892159375, aliases: ['tsp', 'teaspoon', 'teaspoons'] },
  { canonical: 'tbsp', label: 'tablespoons', category: 'volume', toBase: 14.78676478125, aliases: ['tbsp', 'tablespoon', 'tablespoons'] },
  { canonical: 'fl_oz', label: 'fluid ounces', category: 'volume', toBase: 29.5735295625, aliases: ['fl oz', 'fl_oz', 'floz', 'fluid ounce', 'fluid ounces'] },
  { canonical: 'cup', label: 'cups', category: 'volume', toBase: 236.5882365, aliases: ['cup', 'cups'] },
  { canonical: 'pt', label: 'pints', category: 'volume', toBase: 473.176473, aliases: ['pt', 'pint', 'pints'] },
  { canonical: 'qt', label: 'quarts', category: 'volume', toBase: 946.352946, aliases: ['qt', 'quart', 'quarts'] },
  { canonical: 'gal', label: 'gallons', category: 'volume', toBase: 3785.411784, aliases: ['gal', 'gallon', 'gallons'] },

  // Speed (base: m/s)
  { canonical: 'm/s', label: 'm/s', category: 'speed', toBase: 1, aliases: ['m/s', 'mps', 'meters per second', 'metres per second'] },
  { canonical: 'km/h', label: 'km/h', category: 'speed', toBase: 1000 / 3600, aliases: ['km/h', 'kmh', 'kph', 'kmph', 'kilometers per hour', 'kilometres per hour'] },
  { canonical: 'mph', label: 'mph', category: 'speed', toBase: 1609.344 / 3600, aliases: ['mph', 'miles per hour'] },
  { canonical: 'kn', label: 'knots', category: 'speed', toBase: 1852 / 3600, aliases: ['kn', 'kt', 'kts', 'knot', 'knots'] },

  // Area (base: sq meter)
  { canonical: 'sq_m', label: 'square meters', category: 'area', toBase: 1, aliases: ['sq m', 'sqm', 'sq_m', 'm2', 'm^2', 'square meter', 'square meters', 'square metre', 'square metres'] },
  { canonical: 'sq_ft', label: 'square feet', category: 'area', toBase: 0.09290304, aliases: ['sq ft', 'sqft', 'sq_ft', 'ft2', 'ft^2', 'square foot', 'square feet'] },
  { canonical: 'sq_km', label: 'square kilometers', category: 'area', toBase: 1_000_000, aliases: ['sq km', 'sqkm', 'sq_km', 'km2', 'km^2', 'square kilometer', 'square kilometers'] },
  { canonical: 'sq_mi', label: 'square miles', category: 'area', toBase: 2_589_988.110336, aliases: ['sq mi', 'sqmi', 'sq_mi', 'mi2', 'mi^2', 'square mile', 'square miles'] },
  { canonical: 'acre', label: 'acres', category: 'area', toBase: 4046.8564224, aliases: ['acre', 'acres'] },
  { canonical: 'ha', label: 'hectares', category: 'area', toBase: 10_000, aliases: ['ha', 'hectare', 'hectares'] },

  // Data (base: byte, decimal SI standard 1000)
  { canonical: 'B', label: 'bytes', category: 'data', toBase: 1, aliases: ['b', 'byte', 'bytes'] },
  { canonical: 'KB', label: 'KB', category: 'data', toBase: 1e3, aliases: ['kb', 'kilobyte', 'kilobytes'] },
  { canonical: 'MB', label: 'MB', category: 'data', toBase: 1e6, aliases: ['mb', 'megabyte', 'megabytes'] },
  { canonical: 'GB', label: 'GB', category: 'data', toBase: 1e9, aliases: ['gb', 'gigabyte', 'gigabytes'] },
  { canonical: 'TB', label: 'TB', category: 'data', toBase: 1e12, aliases: ['tb', 'terabyte', 'terabytes'] },
];

const TEMP_ALIASES: Record<string, 'C' | 'F' | 'K'> = {
  c: 'C',
  '°c': 'C',
  '° c': 'C',
  degc: 'C',
  'deg c': 'C',
  'degree c': 'C',
  'degrees c': 'C',
  'degrees celsius': 'C',
  'degree celsius': 'C',
  celsius: 'C',
  centigrade: 'C',
  f: 'F',
  '°f': 'F',
  '° f': 'F',
  degf: 'F',
  'deg f': 'F',
  'degree f': 'F',
  'degrees f': 'F',
  'degrees fahrenheit': 'F',
  'degree fahrenheit': 'F',
  fahrenheit: 'F',
  k: 'K',
  kelvin: 'K',
};

const TEMP_LABELS: Record<'C' | 'F' | 'K', string> = {
  C: '°C',
  F: '°F',
  K: 'K',
};

const LINEAR_ALIAS_MAP = new Map<string, LinearUnitDef>();
for (const def of LINEAR_UNITS) {
  for (const alias of def.aliases) {
    LINEAR_ALIAS_MAP.set(alias.toLowerCase(), def);
  }
}

export interface UnitConversionResult {
  value: number;
  fromUnit: string;
  toUnit: string;
  result: number;
  roundedResult: number;
  category: UnitCategory;
  formatted: string;
  /** Optional secondary interpretation when user says e.g. "5.4 feet" (5 ft 4 in vs 5.4 decimal ft) */
  note?: string;
}

function normalizeUnitKey(unit: string): string {
  return String(unit || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function roundNice(n: number): number {
  if (!Number.isFinite(n)) return n;
  if (Math.abs(n) >= 1) return Number(n.toFixed(2));
  return Number(n.toPrecision(4));
}

export function convertUnits(
  value: number,
  fromUnitRaw: string,
  toUnitRaw: string,
  inchesExtra?: number,
  rawNumericToken?: string
): UnitConversionResult {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric value: ${value}`);
  }

  const fromKey = normalizeUnitKey(fromUnitRaw);
  const toKey = normalizeUnitKey(toUnitRaw);

  // Temperature (with absolute-zero validation)
  const fromTemp = TEMP_ALIASES[fromKey];
  const toTemp = TEMP_ALIASES[toKey];
  if (fromTemp || toTemp) {
    if (!fromTemp || !toTemp) {
      throw new Error(`Cannot convert between temperature (${fromUnitRaw}) and non-temperature (${toUnitRaw}).`);
    }
    let celsius: number;
    if (fromTemp === 'C') celsius = value;
    else if (fromTemp === 'F') celsius = (value - 32) * (5 / 9);
    else celsius = value - 273.15;

    if (celsius < -273.15 - 1e-6) {
      throw new Error(`Temperature ${value}${TEMP_LABELS[fromTemp]} is below absolute zero.`);
    }

    let converted: number;
    if (toTemp === 'C') converted = celsius;
    else if (toTemp === 'F') converted = celsius * (9 / 5) + 32;
    else converted = celsius + 273.15;

    const rounded = roundNice(converted);
    return {
      value,
      fromUnit: fromTemp,
      toUnit: toTemp,
      result: converted,
      roundedResult: rounded,
      category: 'temperature',
      formatted: `${value}${TEMP_LABELS[fromTemp]} is ${rounded}${TEMP_LABELS[toTemp]}.`,
    };
  }

  const fromDef = LINEAR_ALIAS_MAP.get(fromKey);
  const toDef = LINEAR_ALIAS_MAP.get(toKey);
  if (!fromDef) {
    throw new Error(`Unsupported source unit: "${fromUnitRaw}".`);
  }
  if (!toDef) {
    throw new Error(`Unsupported target unit: "${toUnitRaw}".`);
  }
  if (fromDef.category !== toDef.category) {
    throw new Error(
      `Incompatible unit categories: cannot convert ${fromDef.canonical} (${fromDef.category}) to ${toDef.canonical} (${toDef.category}).`
    );
  }

  // Handle compound feet + inches (e.g., 5 ft 4 in or -5 ft 4 in)
  let baseValue = value * fromDef.toBase;
  let inputDisplay = `${value} ${fromDef.label}`;
  if (fromDef.canonical === 'ft' && typeof inchesExtra === 'number' && Number.isFinite(inchesExtra) && inchesExtra !== 0) {
    const sign = value < 0 ? -1 : 1;
    baseValue += sign * Math.abs(inchesExtra) * 0.0254;
    inputDisplay = `${value} ft ${Math.abs(inchesExtra)} in`;
  }

  const converted = baseValue / toDef.toBase;
  const rounded = roundNice(converted);

  let note: string | undefined;
  // Only add height nuance when the user typed a single non-zero decimal digit (e.g., "5.4"),
  // avoiding false notes for "5.10" or "5.04".
  const token = rawNumericToken ?? String(value);
  const singleFracMatch = /^(\d+)\.([1-9])$/.exec(token.trim());
  if (
    fromDef.canonical === 'ft' &&
    toDef.canonical === 'cm' &&
    !inchesExtra &&
    singleFracMatch &&
    value >= 3 &&
    value < 8
  ) {
    const wholeFt = Number(singleFracMatch[1]);
    const maybeInches = Number(singleFracMatch[2]);
    const ftInCm = roundNice((wholeFt * 12 + maybeInches) * 2.54);
    note = `Note: ${wholeFt} ft ${maybeInches} in is ${ftInCm} cm.`;
  }

  const formatted = note
    ? `${inputDisplay} is ${rounded} ${toDef.label}. (${note})`
    : `${inputDisplay} is ${rounded} ${toDef.label}.`;

  return {
    value,
    fromUnit: fromDef.canonical,
    toUnit: toDef.canonical,
    result: converted,
    roundedResult: rounded,
    category: fromDef.category,
    formatted,
    note,
  };
}

/**
 * Attempts to deterministically parse a direct natural-language unit conversion query
 * (e.g. "what is 2 feet in cms?", "how tall is 5.4 feet in cm", "5'4\" to cm", "72 degrees F in C")
 * Strictly anchored so non-conversion commands ("Create a doc called 5 ft 4 in to cm") return null.
 */
export function tryParseDirectConversionQuery(rawText: string): UnitConversionResult | null {
  const text = String(rawText || '').trim();
  if (!text || text.length > 120) return null;

  const prefix = `(?:(?:what(?:'s| is)?|how (?:much|many|tall|long|heavy|far|hot|cold|fast) is|convert)\\s+)?`;

  // Pattern 1: strictly anchored compound feet & inches like "5'4\" in cm" or "what is 5 ft 4 in to cm"
  // Require either "'" or whitespace after ft/foot/feet so area units like "ft2" are not misparsed.
  const ftInRegex = new RegExp(
    `^${prefix}(-?\\d+(?:\\.\\d+)?)\\s*(?:'\\s*|(?:ft|foot|feet)\\s+)(\\d+(?:\\.\\d+)?)\\s*(?:"|in|inch|inches)?\\s*(?:to|in|into|=|as)\\s*([a-zA-Z0-9°^/\\s]+?)[?!.\\s]*$`,
    'i'
  );
  const ftInMatch = ftInRegex.exec(text);
  if (ftInMatch) {
    try {
      return convertUnits(Number(ftInMatch[1]), 'ft', ftInMatch[3], Number(ftInMatch[2]));
    } catch {
      return null;
    }
  }

  // Pattern 2: strictly anchored "<prefix>? <number> <fromUnit> (to|in|into|=|as) <toUnit>"
  const unitToken = `[a-zA-Z0-9°^/]+(?:\\s+[a-zA-Z0-9°^/]+){0,2}`;
  const generalRegex = new RegExp(
    `^${prefix}(-?\\d+(?:\\.\\d+)?)\\s*(${unitToken})\\s*(?:to|in|into|=|as)\\s*(${unitToken})[?!.\\s]*$`,
    'i'
  );
  const match = generalRegex.exec(text);
  if (!match) return null;

  try {
    return convertUnits(Number(match[1]), match[2], match[3], undefined, match[1]);
  } catch {
    return null;
  }
}
