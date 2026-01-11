import type { Config, Event, SimConfig } from '../config.js';
import type { ProcessedData, NormalizedImportData } from '../data/eurostat.js';

// Seeded random number generator for deterministic results
class SeededRandom {
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
  }

  next(): number {
    // Simple LCG (Linear Congruential Generator)
    this.seed = (this.seed * 1664525 + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

export interface SupplierNode {
  id: string;
  label: string;
  valve: number; // 0-1, multiplier for flow
  baseValve: number; // store original for recovery
  totalExports: number;
}

export interface ImporterNode {
  id: string;
  label: string;
  stock: number; // 0-1, current tank level
  demandRate: number; // per tick drain rate
  totalImports: number;
  drainSpeed: number; // calculated drain speed for highlighting
}

export interface FlowEdge {
  supplierId: string;
  importerId: string;
  share: number; // 0-1 share of importer's total
  maxFlow: number; // normalized flow rate
  currentFlow: number; // actual flow after valve applied
}

export interface SimulationState {
  suppliers: Map<string, SupplierNode>;
  importers: Map<string, ImporterNode>;
  edges: FlowEdge[];
  tick: number;
  time: number; // normalized time 0-1
  totalTicks: number;
  events: Event[];
  processedEvents: Set<number>; // track which events have been applied
}

export function createSimulation(
  data: ProcessedData,
  config: Config
): SimulationState {
  const simConfig = config.sim;
  const totalTicks = Math.floor(config.video.durationSec * simConfig.tickHz);

  const rng = new SeededRandom(simConfig.seed ?? 42);

  // Create supplier nodes
  const suppliers = new Map<string, SupplierNode>();
  for (const [id, info] of data.partners) {
    suppliers.set(id, {
      id,
      label: id,
      valve: 1.0,
      baseValve: 1.0,
      totalExports: info.totalExports,
    });
  }

  // Create importer nodes with varied demand rates
  const importers = new Map<string, ImporterNode>();
  for (const [id, info] of data.importers) {
    const variance = simConfig.demandVariance;
    const demandMultiplier = 1 + rng.range(-variance, variance);

    importers.set(id, {
      id,
      label: id,
      stock: simConfig.initialStock,
      demandRate: simConfig.baseDemandRate * demandMultiplier,
      totalImports: info.totalImports,
      drainSpeed: 0,
    });
  }

  // Create flow edges
  const edges: FlowEdge[] = data.flows.map((flow) => ({
    supplierId: flow.partner,
    importerId: flow.importer,
    share: flow.share,
    maxFlow: flow.share * simConfig.flowScale * simConfig.baseDemandRate * 2, // Scale flow to roughly match demand
    currentFlow: 0,
  }));

  return {
    suppliers,
    importers,
    edges,
    tick: 0,
    time: 0,
    totalTicks,
    events: [...config.events],
    processedEvents: new Set(),
  };
}

function applyEvents(state: SimulationState): void {
  const currentTime = state.time;

  for (let i = 0; i < state.events.length; i++) {
    if (state.processedEvents.has(i)) continue;

    const event = state.events[i];
    if (event.time > currentTime) continue;

    state.processedEvents.add(i);

    if (event.type === 'SUPPLY_SHOCK') {
      if (event.supplier === 'ALL') {
        for (const supplier of state.suppliers.values()) {
          supplier.valve *= event.valveMul;
        }
      } else {
        const supplier = state.suppliers.get(event.supplier);
        if (supplier) {
          supplier.valve *= event.valveMul;
        }
      }
      console.log(`[t=${currentTime.toFixed(2)}] SUPPLY_SHOCK: ${event.supplier} valve *= ${event.valveMul}`);
    } else if (event.type === 'RECOVERY') {
      if (event.supplier === 'ALL') {
        for (const supplier of state.suppliers.values()) {
          supplier.valve = supplier.baseValve;
        }
      } else {
        const supplier = state.suppliers.get(event.supplier);
        if (supplier) {
          supplier.valve = supplier.baseValve;
        }
      }
      console.log(`[t=${currentTime.toFixed(2)}] RECOVERY: ${event.supplier} valve reset`);
    }
  }
}

export function stepSimulation(state: SimulationState): void {
  state.tick++;
  state.time = state.tick / state.totalTicks;

  // Apply events at this time
  applyEvents(state);

  // Track previous stock for drain speed calculation
  const previousStock = new Map<string, number>();
  for (const [id, importer] of state.importers) {
    previousStock.set(id, importer.stock);
  }

  // Calculate and apply flows
  // First, calculate inflow for each importer
  const inflows = new Map<string, number>();
  for (const importer of state.importers.keys()) {
    inflows.set(importer, 0);
  }

  for (const edge of state.edges) {
    const supplier = state.suppliers.get(edge.supplierId);
    if (!supplier) continue;

    // Flow is limited by edge capacity and supplier valve
    edge.currentFlow = edge.maxFlow * supplier.valve;

    const currentInflow = inflows.get(edge.importerId) || 0;
    inflows.set(edge.importerId, currentInflow + edge.currentFlow);
  }

  // Update importer stocks
  for (const [id, importer] of state.importers) {
    const inflow = inflows.get(id) || 0;
    const netChange = inflow - importer.demandRate;
    importer.stock = Math.max(0, Math.min(1, importer.stock + netChange));

    // Calculate drain speed (negative = draining)
    const prev = previousStock.get(id) || importer.stock;
    importer.drainSpeed = importer.stock - prev;
  }
}

export function getTopDrainingTanks(state: SimulationState, n: number): string[] {
  return Array.from(state.importers.values())
    .filter((imp) => imp.drainSpeed < 0) // Only draining tanks
    .sort((a, b) => a.drainSpeed - b.drainSpeed) // Most negative first
    .slice(0, n)
    .map((imp) => imp.id);
}

export function runFullSimulation(
  data: ProcessedData,
  config: Config
): SimulationState[] {
  const state = createSimulation(data, config);
  const states: SimulationState[] = [];

  // Capture initial state
  states.push(cloneState(state));

  // Run simulation
  const totalTicks = state.totalTicks;
  for (let i = 0; i < totalTicks; i++) {
    stepSimulation(state);
    states.push(cloneState(state));
  }

  return states;
}

function cloneState(state: SimulationState): SimulationState {
  return {
    suppliers: new Map(
      Array.from(state.suppliers.entries()).map(([k, v]) => [k, { ...v }])
    ),
    importers: new Map(
      Array.from(state.importers.entries()).map(([k, v]) => [k, { ...v }])
    ),
    edges: state.edges.map((e) => ({ ...e })),
    tick: state.tick,
    time: state.time,
    totalTicks: state.totalTicks,
    events: state.events,
    processedEvents: new Set(state.processedEvents),
  };
}
