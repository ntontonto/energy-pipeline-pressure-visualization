import { createCanvas, Canvas, CanvasRenderingContext2D } from 'canvas';
import type { Config, RenderConfig } from '../config.js';
import type { SimulationState } from '../sim/model.js';
import { getTopDrainingTanks } from '../sim/model.js';

interface Point {
  x: number;
  y: number;
}

interface LayoutInfo {
  suppliers: Map<string, Point>;
  importers: Map<string, Point>;
  width: number;
  height: number;
}

function calculateLayout(state: SimulationState, config: Config): LayoutInfo {
  const { width, height } = config.video;
  const renderConfig = config.render;

  const supplierCount = state.suppliers.size;
  const importerCount = state.importers.size;

  // Suppliers on the left side in an arc
  const suppliers = new Map<string, Point>();
  const supplierList = Array.from(state.suppliers.keys());

  // Left arc for suppliers (from top to bottom)
  const leftMargin = renderConfig.supplierRadius + 40;
  const supplierArcHeight = height * 0.7;
  const supplierStartY = height * 0.15;

  supplierList.forEach((id, i) => {
    const progress = supplierCount > 1 ? i / (supplierCount - 1) : 0.5;
    const y = supplierStartY + progress * supplierArcHeight;
    // Slight arc curve
    const arcOffset = Math.sin(progress * Math.PI) * 50;
    suppliers.set(id, {
      x: leftMargin + arcOffset,
      y,
    });
  });

  // Importers on the right side as tanks
  const importers = new Map<string, Point>();
  const importerList = Array.from(state.importers.keys());

  const rightMargin = width - renderConfig.tankRadius - 40;
  const importerArcHeight = height * 0.7;
  const importerStartY = height * 0.15;

  importerList.forEach((id, i) => {
    const progress = importerCount > 1 ? i / (importerCount - 1) : 0.5;
    const y = importerStartY + progress * importerArcHeight;
    // Slight arc curve
    const arcOffset = Math.sin(progress * Math.PI) * 50;
    importers.set(id, {
      x: rightMargin - arcOffset,
      y,
    });
  });

  return { suppliers, importers, width, height };
}

function hexToRgba(hex: string, alpha: number = 1): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawPipe(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  width: number,
  flowActive: boolean,
  config: RenderConfig,
  animOffset: number
): void {
  ctx.save();

  // Draw pipe background
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);

  // Bezier curve for smooth pipe
  const midX = (from.x + to.x) / 2;
  ctx.bezierCurveTo(midX, from.y, midX, to.y, to.x, to.y);

  ctx.strokeStyle = hexToRgba(config.pipeColor, 0.4);
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();

  // Draw flow animation if active
  if (flowActive && width > 1) {
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.bezierCurveTo(midX, from.y, midX, to.y, to.x, to.y);

    ctx.strokeStyle = config.pipeActiveColor;
    ctx.lineWidth = width * 0.6;
    ctx.setLineDash([10, 20]);
    ctx.lineDashOffset = -animOffset * 50;
    ctx.stroke();
  }

  ctx.restore();
}

function drawSupplier(
  ctx: CanvasRenderingContext2D,
  pos: Point,
  id: string,
  valve: number,
  config: RenderConfig
): void {
  ctx.save();

  const radius = config.supplierRadius;

  // Outer glow for active suppliers
  if (valve > 0.5) {
    const gradient = ctx.createRadialGradient(
      pos.x, pos.y, radius * 0.5,
      pos.x, pos.y, radius * 1.5
    );
    gradient.addColorStop(0, hexToRgba(config.supplierColor, 0.3));
    gradient.addColorStop(1, 'transparent');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius * 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Main circle with valve-dependent color
  const alpha = 0.3 + valve * 0.7;
  ctx.fillStyle = hexToRgba(config.supplierColor, alpha);
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
  ctx.fill();

  // Border
  ctx.strokeStyle = config.supplierColor;
  ctx.lineWidth = 3;
  ctx.stroke();

  // Valve indicator (arc showing valve position)
  if (valve < 1) {
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius * 0.6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * valve);
    ctx.strokeStyle = config.warningColor;
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  // Label
  if (config.showLabels) {
    ctx.fillStyle = config.textColor;
    ctx.font = 'bold 14px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(id, pos.x, pos.y);
  }

  ctx.restore();
}

function drawTank(
  ctx: CanvasRenderingContext2D,
  pos: Point,
  id: string,
  stock: number,
  isHighlighted: boolean,
  config: RenderConfig
): void {
  ctx.save();

  const radius = config.tankRadius;
  const tankWidth = radius * 1.4;
  const tankHeight = radius * 2;

  const tankLeft = pos.x - tankWidth / 2;
  const tankTop = pos.y - tankHeight / 2;

  // Tank outline (rounded rectangle)
  const cornerRadius = 10;

  ctx.beginPath();
  ctx.roundRect(tankLeft, tankTop, tankWidth, tankHeight, cornerRadius);

  // Empty tank background
  ctx.fillStyle = config.tankEmptyColor;
  ctx.fill();

  // Filled portion
  const fillHeight = tankHeight * stock;
  const fillTop = tankTop + tankHeight - fillHeight;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(tankLeft, tankTop, tankWidth, tankHeight, cornerRadius);
  ctx.clip();

  // Gradient fill
  const gradient = ctx.createLinearGradient(
    tankLeft, fillTop,
    tankLeft + tankWidth, fillTop + fillHeight
  );

  if (stock < 0.3) {
    gradient.addColorStop(0, config.warningColor);
    gradient.addColorStop(1, hexToRgba(config.warningColor, 0.7));
  } else {
    gradient.addColorStop(0, config.tankFillColor);
    gradient.addColorStop(1, hexToRgba(config.tankFillColor, 0.7));
  }

  ctx.fillStyle = gradient;
  ctx.fillRect(tankLeft, fillTop, tankWidth, fillHeight);

  // Water surface ripple effect
  ctx.beginPath();
  ctx.moveTo(tankLeft, fillTop);
  for (let x = 0; x <= tankWidth; x += 5) {
    const wave = Math.sin(x * 0.1 + Date.now() * 0.005) * 2;
    ctx.lineTo(tankLeft + x, fillTop + wave);
  }
  ctx.lineTo(tankLeft + tankWidth, fillTop + fillHeight);
  ctx.lineTo(tankLeft, fillTop + fillHeight);
  ctx.closePath();
  ctx.fillStyle = hexToRgba('#ffffff', 0.1);
  ctx.fill();

  ctx.restore();

  // Tank border
  ctx.beginPath();
  ctx.roundRect(tankLeft, tankTop, tankWidth, tankHeight, cornerRadius);
  ctx.strokeStyle = isHighlighted ? config.warningColor : config.tankStrokeColor;
  ctx.lineWidth = isHighlighted ? 4 : 2;
  ctx.stroke();

  // Highlight glow
  if (isHighlighted) {
    ctx.shadowColor = config.warningColor;
    ctx.shadowBlur = 20;
    ctx.strokeStyle = config.warningColor;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // Label
  if (config.showLabels) {
    ctx.fillStyle = config.textColor;
    ctx.font = 'bold 14px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(id, pos.x, tankTop + tankHeight + 10);

    // Stock percentage
    ctx.font = '12px Arial';
    ctx.fillText(`${Math.round(stock * 100)}%`, pos.x, tankTop + tankHeight + 28);
  }

  ctx.restore();
}

function drawTitle(
  ctx: CanvasRenderingContext2D,
  width: number,
  state: SimulationState,
  config: RenderConfig
): void {
  ctx.save();

  ctx.fillStyle = config.textColor;
  ctx.font = 'bold 32px Arial';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('EU Gas Import Pressure', width / 2, 30);

  ctx.font = '18px Arial';
  ctx.fillStyle = hexToRgba(config.textColor, 0.7);
  ctx.fillText(`Time: ${(state.time * 100).toFixed(0)}%`, width / 2, 70);

  // Check for active shocks
  const activeShocks = state.events.filter(
    (e) => e.type === 'SUPPLY_SHOCK' && e.time <= state.time
  );
  if (activeShocks.length > 0) {
    ctx.fillStyle = config.warningColor;
    ctx.font = 'bold 16px Arial';
    ctx.fillText('⚠ SUPPLY DISRUPTION', width / 2, 100);
  }

  ctx.restore();
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: RenderConfig
): void {
  ctx.save();

  const legendY = height - 80;

  ctx.fillStyle = hexToRgba(config.textColor, 0.6);
  ctx.font = '12px Arial';
  ctx.textAlign = 'center';

  ctx.fillText('Suppliers → Pipes → Importers', width / 2, legendY);
  ctx.fillText('Pipe thickness = import share', width / 2, legendY + 18);
  ctx.fillText('Data: Eurostat nrg_ti_gasm', width / 2, legendY + 36);

  ctx.restore();
}

export function createRenderer(config: Config): {
  canvas: Canvas;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = createCanvas(config.video.width, config.video.height);
  const ctx = canvas.getContext('2d');
  return { canvas, ctx };
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  state: SimulationState,
  config: Config,
  frameNumber: number
): void {
  const { width, height } = config.video;
  const renderConfig = config.render;

  // Clear background
  ctx.fillStyle = renderConfig.backgroundColor;
  ctx.fillRect(0, 0, width, height);

  // Calculate layout
  const layout = calculateLayout(state, config);

  // Animation offset based on frame
  const animOffset = frameNumber / config.video.fps;

  // Get top draining tanks for highlighting
  const topDraining = new Set(getTopDrainingTanks(state, renderConfig.highlightTop));

  // Draw pipes first (behind nodes)
  for (const edge of state.edges) {
    const fromPos = layout.suppliers.get(edge.supplierId);
    const toPos = layout.importers.get(edge.importerId);

    if (!fromPos || !toPos) continue;

    const pipeWidth =
      renderConfig.pipeMinWidth +
      edge.share * (renderConfig.pipeMaxWidth - renderConfig.pipeMinWidth);

    const supplier = state.suppliers.get(edge.supplierId);
    const flowActive = supplier ? supplier.valve > 0 && edge.currentFlow > 0 : false;

    drawPipe(ctx, fromPos, toPos, pipeWidth, flowActive, renderConfig, animOffset);
  }

  // Draw suppliers
  for (const [id, supplier] of state.suppliers) {
    const pos = layout.suppliers.get(id);
    if (!pos) continue;
    drawSupplier(ctx, pos, id, supplier.valve, renderConfig);
  }

  // Draw importers (tanks)
  for (const [id, importer] of state.importers) {
    const pos = layout.importers.get(id);
    if (!pos) continue;
    const isHighlighted = topDraining.has(id);
    drawTank(ctx, pos, id, importer.stock, isHighlighted, renderConfig);
  }

  // Draw title and info
  drawTitle(ctx, width, state, renderConfig);

  // Draw legend
  drawLegend(ctx, width, height, renderConfig);
}

export function getFrameBuffer(canvas: Canvas): Buffer {
  return canvas.toBuffer('raw');
}

export function getFramePNG(canvas: Canvas): Buffer {
  return canvas.toBuffer('image/png');
}
