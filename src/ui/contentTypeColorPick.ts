import * as vscode from 'vscode';
import { IconGenerator } from '../utils/IconGenerator';
import { say } from '../utils/uiLanguage';
import {
  PRESET_CONTENT_TYPE_COLORS,
  findPresetColor,
  isPlausibleColor,
  presetColorLabel,
  readCustomColors,
  removeCustomColor,
  sameColor
} from '../utils/contentTypeColors';

interface ColorPickItem extends vscode.QuickPickItem {
  color?: string;
  /** One of the user's own colors, so it carries a remove button. */
  custom?: boolean;
  /** Opens a text prompt for a color that is not in the list. */
  other?: boolean;
}

export interface PickedContentTypeColor {
  color: string;
  /**
   * Typed in by hand and not in the palette yet. The caller adds it to
   * "My colors" once the backend has accepted it, so a color it refuses never
   * lands in the list.
   */
  isNew: boolean;
}

/**
 * Pick a content type color from the preset palette, the user's own colors, or
 * by typing one (computor-org/issues#154). Resolves to undefined when the user
 * backs out; callers fall back to the color they would have used anyway.
 */
export async function pickContentTypeColor(
  state: vscode.Memento,
  options: { title: string; current?: string; initial?: string }
): Promise<PickedContentTypeColor | undefined> {
  const removeButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('trash'),
    tooltip: say('Remove from my colors', 'Aus meinen Farben entfernen')
  };

  const buildItems = (): ColorPickItem[] => {
    const items: ColorPickItem[] = [];
    if (options.current) {
      items.push({
        label: say('Keep current color', 'Aktuelle Farbe beibehalten'),
        description: options.current,
        iconPath: IconGenerator.getColoredIcon(options.current, 'square'),
        color: options.current
      });
    }
    items.push({ label: say('Preset colors', 'Vordefinierte Farben'), kind: vscode.QuickPickItemKind.Separator });
    for (const preset of PRESET_CONTENT_TYPE_COLORS) {
      items.push({
        label: presetColorLabel(preset),
        description: preset.hex,
        iconPath: IconGenerator.getColoredIcon(preset.hex, 'square'),
        color: preset.hex
      });
    }
    const custom = readCustomColors(state);
    if (custom.length > 0) {
      items.push({ label: say('My colors', 'Meine Farben'), kind: vscode.QuickPickItemKind.Separator });
      for (const color of custom) {
        items.push({
          label: color,
          iconPath: IconGenerator.getColoredIcon(color, 'square'),
          color,
          custom: true,
          buttons: [removeButton]
        });
      }
    }
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({
      label: say('Other color…', 'Andere Farbe …'),
      description: say('hex, rgb(), hsl() or a color name — saved to My colors', 'Hex, rgb(), hsl() oder ein Farbname – wird unter „Meine Farben“ gespeichert'),
      iconPath: new vscode.ThemeIcon('edit'),
      other: true,
      alwaysShow: true
    });
    return items;
  };

  let typed = '';
  const choice = await new Promise<ColorPickItem | undefined>(resolve => {
    const quickPick = vscode.window.createQuickPick<ColorPickItem>();
    let settled = false;
    const finish = (item: ColorPickItem | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(item);
      quickPick.dispose();
    };

    const render = () => {
      const items = buildItems();
      quickPick.items = items;
      const preselect = options.current ?? options.initial;
      const active = items.find(item => item.color !== undefined && sameColor(item.color, preselect));
      if (active) {
        quickPick.activeItems = [active];
      }
    };

    quickPick.title = options.title;
    quickPick.placeholder = say('Pick a color, or type to filter by name or hex', 'Wähle eine Farbe oder tippe, um nach Name oder Hex-Wert zu filtern');
    quickPick.matchOnDescription = true;
    render();

    quickPick.onDidChangeValue(value => { typed = value; });
    quickPick.onDidTriggerItemButton(async event => {
      if (event.item.custom && event.item.color) {
        await removeCustomColor(state, event.item.color);
        render();
      }
    });
    quickPick.onDidAccept(() => finish(quickPick.selectedItems[0] ?? quickPick.activeItems[0]));
    quickPick.onDidHide(() => finish(undefined));
    quickPick.show();
  });

  if (!choice) {
    return undefined;
  }
  if (!choice.other) {
    return choice.color ? { color: choice.color, isNew: false } : undefined;
  }

  const entered = await vscode.window.showInputBox({
    title: options.title,
    prompt: say(
      'Enter a color. It is added to "My colors" so you can pick it again.',
      'Gib eine Farbe ein. Sie wird zu „Meine Farben“ hinzugefügt, damit du sie wieder auswählen kannst.'
    ),
    placeHolder: say('e.g., #FF5733, rgb(255,87,51), teal', 'z. B. #FF5733, rgb(255,87,51), teal'),
    value: isPlausibleColor(typed) ? typed.trim() : (options.current ?? ''),
    validateInput: value => isPlausibleColor(value)
      ? undefined
      : say(
        'Use a hex color (#FF5733), rgb(), hsl() or a CSS color name.',
        'Verwende eine Hex-Farbe (#FF5733), rgb(), hsl() oder einen CSS-Farbnamen.'
      )
  });

  if (!entered) {
    return undefined;
  }
  const color = entered.trim();
  const known = !!findPresetColor(color) || readCustomColors(state).some(existing => sameColor(existing, color));
  return { color, isNew: !known };
}
