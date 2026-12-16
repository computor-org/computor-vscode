import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { pickContentTypeColor } from '../../src/ui/contentTypeColorPick';
import { CUSTOM_COLORS_STATE_KEY, PRESET_CONTENT_TYPE_COLORS } from '../../src/utils/contentTypeColors';
import { IconGenerator } from '../../src/utils/IconGenerator';
import { setUiProfileLanguage } from '../../src/utils/uiLanguage';
import { SimpleMockMemento } from '../helpers/SimpleMockContext';

type Driver = (quickPick: FakeQuickPick) => void | Promise<void>;

/** Enough of vscode.QuickPick for the color picker; `drive` plays the user. */
class FakeQuickPick {
  items: any[] = [];
  activeItems: any[] = [];
  selectedItems: any[] = [];
  title = '';
  placeholder = '';
  matchOnDescription = false;
  private accept: Array<() => void> = [];
  private hide: Array<() => void> = [];
  private button: Array<(e: any) => unknown> = [];
  private value: Array<(v: string) => void> = [];

  constructor(private readonly drive: Driver) {}

  onDidAccept(listener: () => void) { this.accept.push(listener); }
  onDidHide(listener: () => void) { this.hide.push(listener); }
  onDidTriggerItemButton(listener: (e: any) => unknown) { this.button.push(listener); }
  onDidChangeValue(listener: (v: string) => void) { this.value.push(listener); }
  show() { setImmediate(() => { void this.drive(this); }); }
  dispose() { this.hide.forEach(listener => listener()); }

  type(value: string) { this.value.forEach(listener => listener(value)); }
  choose(item: any) { this.selectedItems = [item]; this.accept.forEach(listener => listener()); }
  async pressButton(item: any) { for (const listener of this.button) await listener({ item, button: item.buttons[0] }); }
  cancel() { this.hide.forEach(listener => listener()); }
}

describe('content type color pick (issues#154)', () => {
  const window = vscode.window as any;
  const original = { createQuickPick: window.createQuickPick, showInputBox: window.showInputBox };
  let state: SimpleMockMemento;
  let iconDir: string;

  const driveWith = (drive: Driver) => {
    window.createQuickPick = () => new FakeQuickPick(drive);
  };

  before(() => {
    iconDir = fs.mkdtempSync(path.join(os.tmpdir(), 'computor-icons-'));
    IconGenerator.initialize({ globalStorageUri: { fsPath: iconDir } } as any);
  });

  after(() => {
    fs.rmSync(iconDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    state = new SimpleMockMemento();
    setUiProfileLanguage('en');
  });

  afterEach(() => {
    window.createQuickPick = original.createQuickPick;
    window.showInputBox = original.showInputBox;
    setUiProfileLanguage(undefined);
  });

  it('lists the presets, then the user\'s own colors, then a way to type one', async () => {
    await state.update(CUSTOM_COLORS_STATE_KEY, ['#123456']);
    let seen: any[] = [];
    let active: any[] = [];
    driveWith(quickPick => {
      seen = quickPick.items;
      active = quickPick.activeItems;
      quickPick.choose(quickPick.items.find(item => item.label === 'Blue'));
    });

    const picked = await pickContentTypeColor(state, { title: 'Color', initial: '#43a047' });

    expect(picked).to.deep.equal({ color: '#1e88e5', isNew: false });
    const colors = seen.filter(item => item.color).map(item => item.color);
    expect(colors).to.deep.equal([...PRESET_CONTENT_TYPE_COLORS.map(preset => preset.hex), '#123456']);
    const separators = seen.filter(item => item.kind === vscode.QuickPickItemKind.Separator).map(item => item.label);
    expect(separators).to.deep.equal(['Preset colors', 'My colors', '']);
    expect(seen[seen.length - 1]).to.include({ label: 'Other color…', other: true, alwaysShow: true });
    expect(active.map(item => item.label)).to.deep.equal(['Green']);
    expect(seen.find(item => item.color === '#123456').buttons).to.have.length(1);
  });

  it('offers to keep the current color when editing', async () => {
    let first: any;
    driveWith(quickPick => {
      first = quickPick.items[0];
      quickPick.choose(first);
    });

    const picked = await pickContentTypeColor(state, { title: 'Color', current: 'green' });

    expect(first).to.include({ label: 'Keep current color', description: 'green', color: 'green' });
    expect(picked).to.deep.equal({ color: 'green', isNew: false });
  });

  it('removes one of the user\'s colors from its trash button', async () => {
    await state.update(CUSTOM_COLORS_STATE_KEY, ['#123456', '#abcdef']);
    let after: any[] = [];
    driveWith(async quickPick => {
      await quickPick.pressButton(quickPick.items.find(item => item.color === '#123456'));
      after = quickPick.items;
      quickPick.cancel();
    });

    expect(await pickContentTypeColor(state, { title: 'Color' })).to.equal(undefined);
    expect(state.get(CUSTOM_COLORS_STATE_KEY)).to.deep.equal(['#abcdef']);
    expect(after.filter(item => item.custom).map(item => item.color)).to.deep.equal(['#abcdef']);
  });

  it('takes a typed color and marks it for "My colors"', async () => {
    let prefill: string | undefined;
    let validate: ((value: string) => string | undefined) | undefined;
    driveWith(quickPick => {
      quickPick.type('#0a0b0c');
      quickPick.choose(quickPick.items.find(item => item.other));
    });
    window.showInputBox = async (options: any) => {
      prefill = options.value;
      validate = options.validateInput;
      return ' #0A0B0C ';
    };

    const picked = await pickContentTypeColor(state, { title: 'Color' });

    expect(prefill).to.equal('#0a0b0c');
    expect(validate!('nope nope')).to.be.a('string');
    expect(validate!('#0a0b0c')).to.equal(undefined);
    expect(picked).to.deep.equal({ color: '#0A0B0C', isNew: true });
  });

  it('does not mark a typed preset as new', async () => {
    driveWith(quickPick => quickPick.choose(quickPick.items.find(item => item.other)));
    window.showInputBox = async () => '#E53935';

    expect(await pickContentTypeColor(state, { title: 'Color' })).to.deep.equal({ color: '#E53935', isNew: false });
  });

  it('resolves to undefined when the user backs out', async () => {
    driveWith(quickPick => quickPick.cancel());
    expect(await pickContentTypeColor(state, { title: 'Color' })).to.equal(undefined);
  });
});
