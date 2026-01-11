#!/usr/bin/env node

import { Command } from 'commander';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig, getDefaultConfig, ConfigSchema } from './config.js';

const program = new Command();

program
  .name('energy-viz')
  .description('Generate YouTube Shorts MP4 visualizing EU natural gas import pressure')
  .version('1.0.0');

program
  .command('render')
  .description('Render the visualization video')
  .option('-c, --config <path>', 'Path to config JSON file')
  .option('-o, --out <path>', 'Output MP4 file path', 'output.mp4')
  .option('--init-config <path>', 'Initialize a default config file and exit')
  .action(async (options) => {
    try {
      // Handle init-config
      if (options.initConfig) {
        const configPath = resolve(options.initConfig);
        const defaultConfig = getDefaultConfig();
        writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2));
        console.log(`Default config written to: ${configPath}`);
        return;
      }

      const { checkFfmpeg, encodeVideo } = await import('./render/encode.js');
      const { loadProcessedData } = await import('./data/eurostat.js');

      // Check ffmpeg availability
      const ffmpegAvailable = await checkFfmpeg();
      if (!ffmpegAvailable) {
        console.error('Error: ffmpeg is not installed or not in PATH');
        console.error('Please install ffmpeg: https://ffmpeg.org/download.html');
        process.exit(1);
      }

      // Load config
      let config = getDefaultConfig();
      if (options.config) {
        const configPath = resolve(options.config);
        if (!existsSync(configPath)) {
          console.error(`Config file not found: ${configPath}`);
          process.exit(1);
        }
        console.log(`Loading config from: ${configPath}`);
        config = loadConfig(configPath);
      } else {
        console.log('Using default configuration');
      }

      const outputPath = resolve(options.out);

      console.log('Configuration:');
      console.log(`  Video: ${config.video.width}x${config.video.height} @ ${config.video.fps}fps`);
      console.log(`  Duration: ${config.video.durationSec}s`);
      console.log(`  Data period: ${config.data.periodStart} to ${config.data.periodEnd}`);
      console.log(`  Top importers: ${config.data.euTopN}, Top partners: ${config.data.partnerTopN}`);
      console.log(`  Events: ${config.events.length}`);
      console.log(`  Output: ${outputPath}`);
      console.log('');

      // Fetch and process data
      console.log('Fetching data...');
      const data = await loadProcessedData(config.data);
      console.log(`Loaded ${data.importers.size} importers, ${data.partners.size} partners, ${data.flows.length} flows`);

      // Encode video
      await encodeVideo(data, {
        outputPath,
        config,
      });

      console.log('\nDone! Video generated successfully.');
    } catch (error) {
      console.error('Error:', error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command('fetch')
  .description('Fetch and cache Eurostat data without rendering')
  .option('-c, --config <path>', 'Path to config JSON file')
  .action(async (options) => {
    try {
      const { loadProcessedData } = await import('./data/eurostat.js');

      let config = getDefaultConfig();
      if (options.config) {
        const configPath = resolve(options.config);
        if (!existsSync(configPath)) {
          console.error(`Config file not found: ${configPath}`);
          process.exit(1);
        }
        config = loadConfig(configPath);
      }

      console.log('Fetching data...');
      const data = await loadProcessedData(config.data);
      console.log(`Loaded ${data.importers.size} importers, ${data.partners.size} partners, ${data.flows.length} flows`);

      console.log('\nTop Importers:');
      const sortedImporters = Array.from(data.importers.entries())
        .sort((a, b) => b[1].totalImports - a[1].totalImports);
      for (const [id, info] of sortedImporters) {
        console.log(`  ${id}: ${info.label} (${info.totalImports.toFixed(0)} TJ)`);
      }

      console.log('\nTop Partners:');
      const sortedPartners = Array.from(data.partners.entries())
        .sort((a, b) => b[1].totalExports - a[1].totalExports);
      for (const [id, info] of sortedPartners) {
        console.log(`  ${id}: ${info.label} (${info.totalExports.toFixed(0)} TJ)`);
      }
    } catch (error) {
      console.error('Error:', error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command('init')
  .description('Create a default config file')
  .option('-o, --out <path>', 'Output config file path', 'config.json')
  .action((options) => {
    const configPath = resolve(options.out);
    const defaultConfig = getDefaultConfig();
    writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2));
    console.log(`Default config written to: ${configPath}`);
  });

program.parse();
