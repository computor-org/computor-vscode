import { expect } from 'chai';
import {
  CUSTOM_COLORS_STATE_KEY,
  DEFAULT_CONTENT_TYPE_COLOR,
  MAX_CUSTOM_COLORS,
  PRESET_CONTENT_TYPE_COLORS,
  findPresetColor,
  isPlausibleColor,
  readCustomColors,
  removeCustomColor,
  sameColor,
  sanitizeCustomColors,
  saveCustomColor,
  withCustomColor,
  withoutCustomColor
} from '../../src/utils/contentTypeColors';
import { SimpleMockMemento } from '../helpers/SimpleMockContext';

describe('content type colors (issues#154)', () => {
  describe('preset palette', () => {
    it('holds distinct lowercase #rrggbb colors with both languages', () => {
      const hexes = PRESET_CONTENT_TYPE_COLORS.map(preset => preset.hex);
      expect(hexes.length).to.be.greaterThan(8);
      expect(new Set(hexes).size).to.equal(hexes.length);
      for (const preset of PRESET_CONTENT_TYPE_COLORS) {
        expect(preset.hex).to.match(/^#[0-9a-f]{6}$/);
        expect(preset.en).to.not.equal('');
        expect(preset.de).to.not.equal('');
      }
    });

    it('defaults new types to one of the presets', () => {
      expect(findPresetColor(DEFAULT_CONTENT_TYPE_COLOR)).to.not.equal(undefined);
    });
  });

  describe('isPlausibleColor', () => {
    it('accepts what the backend accepts', () => {
      for (const color of ['#FF5733', '#ff5733', '#123', '#1234', '#12345678', 'rgb(255, 87, 51)',
        'rgba(255,87,51,0.8)', 'hsl(9, 100%, 60%)', 'hsla(9, 100%, 60%, .5)', 'teal', ' Green ']) {
        expect(isPlausibleColor(color), color).to.equal(true);
      }
    });

    it('turns away what cannot be a color', () => {
      for (const color of ['', '   ', '#12345', '#ggg', 'rgb(1, 2)', 'light blue', 'url(x)', '<b>', 'red;']) {
        expect(isPlausibleColor(color), color).to.equal(false);
      }
      expect(isPlausibleColor(undefined)).to.equal(false);
      expect(isPlausibleColor(null)).to.equal(false);
    });
  });

  it('treats spellings of one hex color as the same color', () => {
    expect(sameColor('#ABC', '#aabbcc')).to.equal(true);
    expect(sameColor(' #43A047', '#43a047')).to.equal(true);
    expect(sameColor('green', '#008000')).to.equal(false);
    expect(sameColor(undefined, '#43a047')).to.equal(false);
    expect(findPresetColor('#43A047')?.en).to.equal('Green');
  });

  describe('custom color list', () => {
    it('appends a new color and leaves repeats, presets and junk out', () => {
      expect(withCustomColor([], '#123456')).to.deep.equal(['#123456']);
      const list = ['#123456'];
      expect(withCustomColor(list, '#123456')).to.equal(list);
      expect(withCustomColor(list, '#E53935')).to.equal(list);
      expect(withCustomColor(list, 'not a color')).to.equal(list);
      expect(withCustomColor(list, 'rgb(1, 2, 3)')).to.deep.equal(['#123456', 'rgb(1, 2, 3)']);
    });

    it('drops the oldest color past the cap', () => {
      let list: string[] = [];
      for (let i = 0; i <= MAX_CUSTOM_COLORS; i++) {
        list = withCustomColor(list, `#0000${i.toString(16).padStart(2, '0')}`);
      }
      expect(list).to.have.length(MAX_CUSTOM_COLORS);
      expect(list[0]).to.equal('#000001');
    });

    it('removes a color whatever its spelling', () => {
      expect(withoutCustomColor(['#aabbcc', '#123456'], '#ABC')).to.deep.equal(['#123456']);
    });

    it('cleans whatever was stored', () => {
      expect(sanitizeCustomColors(undefined)).to.deep.equal([]);
      expect(sanitizeCustomColors('#123456')).to.deep.equal([]);
      expect(sanitizeCustomColors(['#123456', 42, '#123456', 'nope nope', '#43a047', ' #abcdef '])).to.deep.equal(['#123456', '#abcdef']);
    });
  });

  it('keeps the list in globalState', async () => {
    const state = new SimpleMockMemento();
    expect(readCustomColors(state)).to.deep.equal([]);

    expect(await saveCustomColor(state, '#123456')).to.deep.equal(['#123456']);
    expect(await saveCustomColor(state, '#abcdef')).to.deep.equal(['#123456', '#abcdef']);
    expect(state.get(CUSTOM_COLORS_STATE_KEY)).to.deep.equal(['#123456', '#abcdef']);

    expect(await removeCustomColor(state, '#123456')).to.deep.equal(['#abcdef']);
    expect(readCustomColors(state)).to.deep.equal(['#abcdef']);
  });
});
