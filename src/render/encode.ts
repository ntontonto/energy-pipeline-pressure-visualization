import { spawn, ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Canvas } from 'canvas';
import type { Config } from '../config.js';
import { createRenderer, renderFrame, getFramePNG } from './canvas.js';
import { runFullSimulation } from '../sim/model.js';
import type { ProcessedData } from '../data/eurostat.js';

interface EncoderOptions {
  outputPath: string;
  config: Config;
  onProgress?: (frame: number, total: number) => void;
}

export async function encodeVideo(
  data: ProcessedData,
  options: EncoderOptions
): Promise<void> {
  const { outputPath, config, onProgress } = options;
  const { width, height, fps, durationSec } = config.video;

  console.log('Running simulation...');
  const states = runFullSimulation(data, config);
  const totalFrames = states.length;

  console.log(`Simulation complete: ${totalFrames} frames`);

  // Create renderer
  const { canvas, ctx } = createRenderer(config);

  // Use piped raw frames to ffmpeg
  console.log('Starting ffmpeg encoder...');

  const ffmpegArgs = [
    '-y', // Overwrite output
    '-f', 'rawvideo',
    '-vcodec', 'rawvideo',
    '-pix_fmt', 'bgra', // node-canvas raw format
    '-s', `${width}x${height}`,
    '-r', fps.toString(),
    '-i', '-', // Read from stdin
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '18',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath,
  ];

  const ffmpeg = spawn('ffmpeg', ffmpegArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let ffmpegError = '';
  ffmpeg.stderr.on('data', (data: Buffer) => {
    ffmpegError += data.toString();
  });

  const writeFrame = (frameBuffer: Buffer): Promise<void> => {
    return new Promise((resolve, reject) => {
      const canWrite = ffmpeg.stdin.write(frameBuffer);
      if (canWrite) {
        resolve();
      } else {
        ffmpeg.stdin.once('drain', resolve);
      }
    });
  };

  try {
    for (let i = 0; i < totalFrames; i++) {
      const state = states[i];
      renderFrame(ctx, state, config, i);

      const frameBuffer = canvas.toBuffer('raw');
      await writeFrame(frameBuffer);

      if (onProgress) {
        onProgress(i + 1, totalFrames);
      }

      // Log progress every 10%
      if ((i + 1) % Math.ceil(totalFrames / 10) === 0) {
        const pct = Math.round(((i + 1) / totalFrames) * 100);
        console.log(`Encoding: ${pct}% (${i + 1}/${totalFrames} frames)`);
      }
    }

    // Close stdin to signal end of input
    ffmpeg.stdin.end();

    // Wait for ffmpeg to finish
    await new Promise<void>((resolve, reject) => {
      ffmpeg.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`ffmpeg exited with code ${code}: ${ffmpegError}`));
        }
      });
      ffmpeg.on('error', reject);
    });

    console.log(`Video saved to: ${outputPath}`);
  } catch (error) {
    ffmpeg.kill();
    throw error;
  }
}

// Alternative: render frames to disk then encode (for debugging)
export async function encodeVideoViaDisk(
  data: ProcessedData,
  options: EncoderOptions
): Promise<void> {
  const { outputPath, config, onProgress } = options;
  const { width, height, fps } = config.video;

  console.log('Running simulation...');
  const states = runFullSimulation(data, config);
  const totalFrames = states.length;

  console.log(`Simulation complete: ${totalFrames} frames`);

  // Create temp directory for frames
  const tempDir = join(process.cwd(), '.temp_frames');
  if (existsSync(tempDir)) {
    rmSync(tempDir, { recursive: true });
  }
  mkdirSync(tempDir, { recursive: true });

  // Create renderer
  const { canvas, ctx } = createRenderer(config);

  // Render all frames
  console.log('Rendering frames...');
  for (let i = 0; i < totalFrames; i++) {
    const state = states[i];
    renderFrame(ctx, state, config, i);

    const framePath = join(tempDir, `frame_${i.toString().padStart(6, '0')}.png`);
    const pngBuffer = getFramePNG(canvas);

    const ws = createWriteStream(framePath);
    ws.write(pngBuffer);
    ws.end();

    if (onProgress) {
      onProgress(i + 1, totalFrames);
    }

    if ((i + 1) % Math.ceil(totalFrames / 10) === 0) {
      const pct = Math.round(((i + 1) / totalFrames) * 100);
      console.log(`Rendering: ${pct}% (${i + 1}/${totalFrames} frames)`);
    }
  }

  // Encode with ffmpeg
  console.log('Encoding video...');
  const ffmpegArgs = [
    '-y',
    '-framerate', fps.toString(),
    '-i', join(tempDir, 'frame_%06d.png'),
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '18',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ffmpegArgs, {
      stdio: ['inherit', 'inherit', 'inherit'],
    });

    ffmpeg.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code}`));
      }
    });
    ffmpeg.on('error', reject);
  });

  // Cleanup temp directory
  rmSync(tempDir, { recursive: true });

  console.log(`Video saved to: ${outputPath}`);
}

// Check if ffmpeg is available
export async function checkFfmpeg(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', ['-version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.on('close', (code) => {
      resolve(code === 0);
    });

    proc.on('error', () => {
      resolve(false);
    });
  });
}
