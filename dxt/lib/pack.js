// Channel packing: every output channel is one input channel (or a constant)
// pushed through levels, gamma and an optional invert.
import { clamp } from './util.js';

export const CHANNELS = ['R', 'G', 'B', 'A'];
export const SOURCE_LETTERS = ['A', 'B', 'C', 'D'];
export const CHANNEL_LABELS = { R: 'Red', G: 'Green', B: 'Blue', A: 'Alpha', LUMA: 'Luminance', ONE: 'One · 255', ZERO: 'Zero · 0' };
const CHANNEL_INDEX = { R: 0, G: 1, B: 2, A: 3 };

const map = (source, channel) => ({ source, channel, invert: false });

// One entry per preset: badge text, what each source slot holds, the channel
// mappings it applies (null = leave as they are), and the export settings it
// forces. `srgb: 'from-source-a'` follows slot A's colour space.
export const PRESETS = {
  'custom': {
    badge: ['RGBA', 'custom'], roles: ['Source A', 'Source B', 'Source C', 'Source D'],
    mappings: null, format: null, srgb: null,
  },
  'ue-orm': {
    badge: ['ORM', 'Unreal'], roles: ['Ambient occlusion', 'Roughness', 'Metalness', 'Unused'],
    mappings: [map('A', 'R'), map('B', 'R'), map('C', 'R'), map('CONST', 'ONE')], format: '7', srgb: false,
  },
  'unity-mask': {
    badge: ['MASK', 'HDRP'], roles: ['Metallic', 'Ambient occlusion', 'Detail mask', 'Smoothness'],
    mappings: [map('A', 'R'), map('B', 'R'), map('C', 'R'), map('D', 'R')], format: '7', srgb: false,
  },
  'bc5-normal': {
    badge: ['XY', 'normal'], roles: ['Normal map', 'Unused', 'Unused', 'Unused'],
    mappings: [map('A', 'R'), map('A', 'G'), map('CONST', 'ZERO'), map('CONST', 'ONE')], format: '5', srgb: false,
  },
  'passthrough': {
    badge: ['RGBA', 'pass'], roles: ['RGBA texture', 'Unused', 'Unused', 'Unused'],
    mappings: CHANNELS.map(ch => map('A', ch)), format: '7', srgb: 'from-source-a',
  },
};

export function defaultMappings() {
  return CHANNELS.map(ch => ({ source: 'A', channel: ch, invert: false, black: 0, white: 255, gamma: 1 }));
}

export function presetMappings(name) {
  return PRESETS[name].mappings.map(m => ({ ...m, black: 0, white: 255, gamma: 1 }));
}

// Albedo-like file names are colour data; everything else is linear data.
export function guessSpace(name) { return /(albedo|base.?color|diffuse|color)/i.test(name) ? 'srgb' : 'linear'; }

// resized: RGBA byte arrays for slots A-D at w x h (null = empty slot, reads as 0).
export function packChannels(resized, mappings, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let c = 0; c < 4; c++) {
    const m = mappings[c], srcIndex = SOURCE_LETTERS.indexOf(m.source), data = srcIndex >= 0 ? resized[srcIndex] : null;
    const black = m.black / 255, white = m.white / 255, invGamma = 1 / Math.max(.01, m.gamma);
    const ci = CHANNEL_INDEX[m.channel];
    for (let p = 0; p < w * h; p++) {
      let v;
      if (m.channel === 'ONE') v = 1;
      else if (m.channel === 'ZERO') v = 0;
      else if (!data) v = 0;
      else {
        const q = p * 4;
        if (m.channel === 'LUMA') v = (data[q] * .2126 + data[q + 1] * .7152 + data[q + 2] * .0722) / 255;
        else v = data[q + ci] / 255;
      }
      v = clamp((v - black) / Math.max(1 / 255, white - black), 0, 1);
      v = Math.pow(v, invGamma);
      if (m.invert) v = 1 - v;
      out[p * 4 + c] = Math.round(v * 255);
    }
  }
  return out;
}
