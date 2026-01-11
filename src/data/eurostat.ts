import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataConfig } from '../config.js';

// Eurostat JSON-stat response structure
interface EurostatResponse {
  version: string;
  label: string;
  id: string[];
  size: number[];
  dimension: {
    [key: string]: {
      label: string;
      category: {
        index: { [key: string]: number };
        label: { [key: string]: string };
      };
    };
  };
  value: { [key: string]: number } | number[];
}

// Processed import data
export interface ImportData {
  importer: string;
  importerLabel: string;
  partner: string;
  partnerLabel: string;
  value: number; // average monthly value in TJ
}

export interface NormalizedImportData {
  importer: string;
  importerLabel: string;
  partner: string;
  partnerLabel: string;
  share: number; // 0-1 share of total imports
  absoluteValue: number;
}

export interface ProcessedData {
  importers: Map<string, { label: string; totalImports: number }>;
  partners: Map<string, { label: string; totalExports: number }>;
  flows: NormalizedImportData[];
}

// EU member state ISO2 codes (main gas importers)
const EU_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'EL', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

// Major gas partner countries
const PARTNER_COUNTRIES = new Set([
  'RU', 'NO', 'DZ', 'US', 'QA', 'NG', 'LY', 'AZ', 'TR', 'UK', 'BY', 'KZ',
]);

// ISO2 to ISO3 mapping for display
const ISO2_TO_ISO3: { [key: string]: string } = {
  'AT': 'AUT', 'BE': 'BEL', 'BG': 'BGR', 'HR': 'HRV', 'CY': 'CYP',
  'CZ': 'CZE', 'DK': 'DNK', 'EE': 'EST', 'FI': 'FIN', 'FR': 'FRA',
  'DE': 'DEU', 'EL': 'GRC', 'HU': 'HUN', 'IE': 'IRL', 'IT': 'ITA',
  'LV': 'LVA', 'LT': 'LTU', 'LU': 'LUX', 'MT': 'MLT', 'NL': 'NLD',
  'PL': 'POL', 'PT': 'PRT', 'RO': 'ROU', 'SK': 'SVK', 'SI': 'SVN',
  'ES': 'ESP', 'SE': 'SWE',
  'RU': 'RUS', 'NO': 'NOR', 'DZ': 'DZA', 'US': 'USA', 'QA': 'QAT',
  'NG': 'NGA', 'LY': 'LBY', 'AZ': 'AZE', 'TR': 'TUR', 'UK': 'GBR',
  'BY': 'BLR', 'KZ': 'KAZ',
};

function toISO3(iso2: string): string {
  return ISO2_TO_ISO3[iso2] || iso2;
}

function getCacheFilePath(config: DataConfig): string {
  const cacheKey = `${config.datasetCode}_${config.periodStart}_${config.periodEnd}`;
  return join(config.cacheDir, `${cacheKey}.json`);
}

async function fetchFromEurostat(config: DataConfig): Promise<EurostatResponse> {
  // Build Eurostat JSON-stat API URL
  // nrg_ti_gasm: Imports of natural gas by partner country - monthly data
  // Dimensions: freq, nrg_bal, siec, unit, geo, partner, time
  const baseUrl = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data';
  const dataset = config.datasetCode;

  // Build filter parameters
  const params = new URLSearchParams({
    format: 'JSON',
    lang: 'en',
    freq: 'M',
    nrg_bal: 'IMP', // Imports
    siec: 'G3000', // Natural gas
    unit: 'TJ_GCV', // Terajoules (Gross Calorific Value)
  });

  // Add time filter - use monthly format (YYYY-MM)
  // Generate all months in the range
  const startParts = config.periodStart.split('-');
  const endParts = config.periodEnd.split('-');
  let year = parseInt(startParts[0]);
  let month = parseInt(startParts[1]);
  const endYear = parseInt(endParts[0]);
  const endMonth = parseInt(endParts[1]);

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const timeStr = `${year}-${month.toString().padStart(2, '0')}`;
    params.append('time', timeStr);
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }

  const url = `${baseUrl}/${dataset}?${params.toString()}`;
  console.log(`Fetching from Eurostat: ${url}`);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Eurostat API error: ${response.status} ${response.statusText}`);
  }

  return await response.json() as EurostatResponse;
}

function parseEurostatResponse(
  response: EurostatResponse,
  config: DataConfig
): ImportData[] {
  const imports: ImportData[] = [];

  const dimensions = response.id;
  const sizes = response.size;

  // Get dimension indices
  const geoIdx = dimensions.indexOf('geo');
  const partnerIdx = dimensions.indexOf('partner');
  const timeIdx = dimensions.indexOf('time');

  if (geoIdx === -1 || partnerIdx === -1 || timeIdx === -1) {
    throw new Error('Missing required dimensions in Eurostat response');
  }

  const geoDim = response.dimension['geo'];
  const partnerDim = response.dimension['partner'];
  const timeDim = response.dimension['time'];

  const geoIndex = geoDim.category.index;
  const geoLabels = geoDim.category.label;
  const partnerIndex = partnerDim.category.index;
  const partnerLabels = partnerDim.category.label;
  const timeIndex = timeDim.category.index;

  // Filter times within our period
  const startMonth = config.periodStart;
  const endMonth = config.periodEnd;
  const validTimes = Object.keys(timeIndex).filter(t => {
    const normalized = t.replace('M', '-');
    return normalized >= startMonth && normalized <= endMonth;
  });

  // Aggregate values by importer-partner pair
  const aggregated = new Map<string, { sum: number; count: number; importerLabel: string; partnerLabel: string }>();

  const values = response.value;
  const isArrayValues = Array.isArray(values);

  // Calculate linear index for each combination
  for (const [geoCode, geoPos] of Object.entries(geoIndex)) {
    if (!EU_COUNTRIES.has(geoCode)) continue;

    for (const [partnerCode, partnerPos] of Object.entries(partnerIndex)) {
      if (!PARTNER_COUNTRIES.has(partnerCode)) continue;
      if (geoCode === partnerCode) continue; // Skip self-imports

      for (const timeCode of validTimes) {
        const timePos = timeIndex[timeCode];

        // Calculate linear index based on dimension order
        let linearIdx = 0;
        let multiplier = 1;
        for (let i = dimensions.length - 1; i >= 0; i--) {
          let pos = 0;
          if (i === geoIdx) pos = geoPos;
          else if (i === partnerIdx) pos = partnerPos;
          else if (i === timeIdx) pos = timePos;
          // Other dimensions are fixed (freq=M, nrg_bal=IMP, etc.)

          linearIdx += pos * multiplier;
          multiplier *= sizes[i];
        }

        const value = isArrayValues
          ? values[linearIdx]
          : values[linearIdx.toString()];

        if (value !== undefined && value !== null && !isNaN(value)) {
          const key = `${geoCode}|${partnerCode}`;
          const existing = aggregated.get(key);
          if (existing) {
            existing.sum += value;
            existing.count += 1;
          } else {
            aggregated.set(key, {
              sum: value,
              count: 1,
              importerLabel: geoLabels[geoCode] || geoCode,
              partnerLabel: partnerLabels[partnerCode] || partnerCode,
            });
          }
        }
      }
    }
  }

  // Convert to ImportData array with averages
  for (const [key, data] of aggregated) {
    const [importer, partner] = key.split('|');
    imports.push({
      importer: toISO3(importer),
      importerLabel: data.importerLabel,
      partner: toISO3(partner),
      partnerLabel: data.partnerLabel,
      value: data.sum / data.count,
    });
  }

  return imports;
}

function generateFallbackData(): ImportData[] {
  // Representative data based on 2023-2024 EU gas import patterns
  // Values are approximate monthly averages in TJ
  const data: ImportData[] = [
    // Germany (DEU)
    { importer: 'DEU', importerLabel: 'Germany', partner: 'NOR', partnerLabel: 'Norway', value: 120000 },
    { importer: 'DEU', importerLabel: 'Germany', partner: 'NLD', partnerLabel: 'Netherlands', value: 45000 },
    { importer: 'DEU', importerLabel: 'Germany', partner: 'USA', partnerLabel: 'United States', value: 35000 },
    { importer: 'DEU', importerLabel: 'Germany', partner: 'QAT', partnerLabel: 'Qatar', value: 15000 },
    { importer: 'DEU', importerLabel: 'Germany', partner: 'RUS', partnerLabel: 'Russia', value: 8000 },

    // Italy (ITA)
    { importer: 'ITA', importerLabel: 'Italy', partner: 'DZA', partnerLabel: 'Algeria', value: 85000 },
    { importer: 'ITA', importerLabel: 'Italy', partner: 'AZE', partnerLabel: 'Azerbaijan', value: 45000 },
    { importer: 'ITA', importerLabel: 'Italy', partner: 'QAT', partnerLabel: 'Qatar', value: 30000 },
    { importer: 'ITA', importerLabel: 'Italy', partner: 'NOR', partnerLabel: 'Norway', value: 25000 },
    { importer: 'ITA', importerLabel: 'Italy', partner: 'LBY', partnerLabel: 'Libya', value: 18000 },

    // France (FRA)
    { importer: 'FRA', importerLabel: 'France', partner: 'NOR', partnerLabel: 'Norway', value: 65000 },
    { importer: 'FRA', importerLabel: 'France', partner: 'USA', partnerLabel: 'United States', value: 35000 },
    { importer: 'FRA', importerLabel: 'France', partner: 'DZA', partnerLabel: 'Algeria', value: 25000 },
    { importer: 'FRA', importerLabel: 'France', partner: 'QAT', partnerLabel: 'Qatar', value: 20000 },
    { importer: 'FRA', importerLabel: 'France', partner: 'NGA', partnerLabel: 'Nigeria', value: 15000 },

    // Netherlands (NLD)
    { importer: 'NLD', importerLabel: 'Netherlands', partner: 'NOR', partnerLabel: 'Norway', value: 55000 },
    { importer: 'NLD', importerLabel: 'Netherlands', partner: 'USA', partnerLabel: 'United States', value: 25000 },
    { importer: 'NLD', importerLabel: 'Netherlands', partner: 'QAT', partnerLabel: 'Qatar', value: 18000 },
    { importer: 'NLD', importerLabel: 'Netherlands', partner: 'GBR', partnerLabel: 'United Kingdom', value: 12000 },

    // Spain (ESP)
    { importer: 'ESP', importerLabel: 'Spain', partner: 'USA', partnerLabel: 'United States', value: 45000 },
    { importer: 'ESP', importerLabel: 'Spain', partner: 'DZA', partnerLabel: 'Algeria', value: 40000 },
    { importer: 'ESP', importerLabel: 'Spain', partner: 'NGA', partnerLabel: 'Nigeria', value: 25000 },
    { importer: 'ESP', importerLabel: 'Spain', partner: 'QAT', partnerLabel: 'Qatar', value: 18000 },
    { importer: 'ESP', importerLabel: 'Spain', partner: 'TTO', partnerLabel: 'Trinidad', value: 12000 },

    // Poland (POL)
    { importer: 'POL', importerLabel: 'Poland', partner: 'NOR', partnerLabel: 'Norway', value: 35000 },
    { importer: 'POL', importerLabel: 'Poland', partner: 'USA', partnerLabel: 'United States', value: 18000 },
    { importer: 'POL', importerLabel: 'Poland', partner: 'QAT', partnerLabel: 'Qatar', value: 12000 },

    // Belgium (BEL)
    { importer: 'BEL', importerLabel: 'Belgium', partner: 'NOR', partnerLabel: 'Norway', value: 30000 },
    { importer: 'BEL', importerLabel: 'Belgium', partner: 'USA', partnerLabel: 'United States', value: 22000 },
    { importer: 'BEL', importerLabel: 'Belgium', partner: 'QAT', partnerLabel: 'Qatar', value: 15000 },
    { importer: 'BEL', importerLabel: 'Belgium', partner: 'GBR', partnerLabel: 'United Kingdom', value: 10000 },

    // Austria (AUT)
    { importer: 'AUT', importerLabel: 'Austria', partner: 'RUS', partnerLabel: 'Russia', value: 25000 },
    { importer: 'AUT', importerLabel: 'Austria', partner: 'NOR', partnerLabel: 'Norway', value: 15000 },
    { importer: 'AUT', importerLabel: 'Austria', partner: 'DEU', partnerLabel: 'Germany', value: 8000 },

    // Hungary (HUN)
    { importer: 'HUN', importerLabel: 'Hungary', partner: 'RUS', partnerLabel: 'Russia', value: 28000 },
    { importer: 'HUN', importerLabel: 'Hungary', partner: 'AUT', partnerLabel: 'Austria', value: 5000 },

    // Czech Republic (CZE)
    { importer: 'CZE', importerLabel: 'Czechia', partner: 'NOR', partnerLabel: 'Norway', value: 18000 },
    { importer: 'CZE', importerLabel: 'Czechia', partner: 'DEU', partnerLabel: 'Germany', value: 12000 },
  ];

  return data;
}

export async function fetchAndCacheData(config: DataConfig): Promise<ImportData[]> {
  const cachePath = getCacheFilePath(config);

  // Check cache first
  if (existsSync(cachePath)) {
    console.log(`Loading cached data from ${cachePath}`);
    const cached = JSON.parse(readFileSync(cachePath, 'utf-8'));
    return cached as ImportData[];
  }

  // Ensure cache directory exists
  mkdirSync(config.cacheDir, { recursive: true });

  let imports: ImportData[];

  try {
    // Try to fetch from Eurostat
    const response = await fetchFromEurostat(config);
    imports = parseEurostatResponse(response, config);

    if (imports.length === 0) {
      console.warn('No data from Eurostat API, using fallback data');
      imports = generateFallbackData();
    }
  } catch (error) {
    console.warn(`Failed to fetch from Eurostat: ${error}`);
    console.log('Using fallback representative data');
    imports = generateFallbackData();
  }

  // Cache the data
  writeFileSync(cachePath, JSON.stringify(imports, null, 2));
  console.log(`Cached ${imports.length} import records to ${cachePath}`);

  return imports;
}

export function normalizeData(
  imports: ImportData[],
  config: DataConfig
): ProcessedData {
  // Calculate total imports per importer
  const importerTotals = new Map<string, { label: string; total: number }>();
  const partnerTotals = new Map<string, { label: string; total: number }>();

  for (const imp of imports) {
    const existing = importerTotals.get(imp.importer);
    if (existing) {
      existing.total += imp.value;
    } else {
      importerTotals.set(imp.importer, { label: imp.importerLabel, total: imp.value });
    }

    const partnerExisting = partnerTotals.get(imp.partner);
    if (partnerExisting) {
      partnerExisting.total += imp.value;
    } else {
      partnerTotals.set(imp.partner, { label: imp.partnerLabel, total: imp.value });
    }
  }

  // Get top N importers by total imports
  const topImporters = Array.from(importerTotals.entries())
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, config.euTopN)
    .map(([code]) => code);

  // Get top N partners globally
  const topPartnersGlobal = Array.from(partnerTotals.entries())
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, config.partnerTopN)
    .map(([code]) => code);

  // Normalize flows
  const flows: NormalizedImportData[] = [];
  const importersMap = new Map<string, { label: string; totalImports: number }>();
  const partnersMap = new Map<string, { label: string; totalExports: number }>();

  for (const imp of imports) {
    if (!topImporters.includes(imp.importer)) continue;
    if (!topPartnersGlobal.includes(imp.partner)) continue;

    const importerTotal = importerTotals.get(imp.importer)!.total;
    const share = imp.value / importerTotal;

    flows.push({
      importer: imp.importer,
      importerLabel: imp.importerLabel,
      partner: imp.partner,
      partnerLabel: imp.partnerLabel,
      share,
      absoluteValue: imp.value,
    });

    if (!importersMap.has(imp.importer)) {
      importersMap.set(imp.importer, {
        label: imp.importerLabel,
        totalImports: importerTotal,
      });
    }

    if (!partnersMap.has(imp.partner)) {
      partnersMap.set(imp.partner, {
        label: imp.partnerLabel,
        totalExports: partnerTotals.get(imp.partner)!.total,
      });
    }
  }

  return {
    importers: importersMap,
    partners: partnersMap,
    flows,
  };
}

export async function loadProcessedData(config: DataConfig): Promise<ProcessedData> {
  const raw = await fetchAndCacheData(config);
  return normalizeData(raw, config);
}
