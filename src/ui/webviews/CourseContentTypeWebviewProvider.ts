import * as vscode from 'vscode';
import { BaseWebviewProvider } from './BaseWebviewProvider';
import { CourseContentTypeGet, CourseList, CourseContentKindList } from '../../types/generated';
import { ComputorApiService } from '../../services/ComputorApiService';
import { LecturerTreeDataProvider } from '../tree/lecturer/LecturerTreeDataProvider';
import { escapeHtml, infoRowText, infoRowCode, infoRow, section, badge, colorSwatch, formGroup, textInput, textareaInput, detailGrid } from './shared/webviewHelpers';
import { notify } from '../../utils/notify';
import { say, uiLanguage } from '../../utils/uiLanguage';
import { localizedKindTitle } from '../../utils/contentLanguage';
import { showErrorWithSeverity } from '../../utils/errorDisplay';
import { PRESET_CONTENT_TYPE_COLORS, presetColorLabel, readCustomColors, removeCustomColor, saveCustomColor } from '../../utils/contentTypeColors';

/** Serialize for a <script> body: JSON, with `<` escaped so it can't close the tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export class CourseContentTypeWebviewProvider extends BaseWebviewProvider {
  private apiService: ComputorApiService;
  private treeDataProvider?: LecturerTreeDataProvider;

  constructor(context: vscode.ExtensionContext, apiService: ComputorApiService, treeDataProvider?: LecturerTreeDataProvider) {
    super(context, 'computor.courseContentTypeView');
    this.apiService = apiService;
    this.treeDataProvider = treeDataProvider;
  }

  protected async getWebviewContent(data?: {
    contentType: CourseContentTypeGet;
    course: CourseList;
    contentKind?: CourseContentKindList;
  }): Promise<string> {
    if (!data?.contentType) {
      return this.getBaseHtml(say('Content Type', 'Inhaltstyp'), say('<p>No content type data available</p>', '<p>Keine Daten zum Inhaltstyp verfügbar</p>'));
    }

    const { contentType, course, contentKind } = data;

    let kind = contentKind;
    if (!kind) {
      try {
        const kinds = await this.apiService.getCourseContentKinds();
        kind = kinds.find(k => k.id === contentType.course_content_kind_id);
      } catch (error) {
        console.error('Failed to get content kind:', error);
      }
    }

    const color = contentType.color || '#888888';

    const headerHtml = `
      <h1>${colorSwatch(color)} ${escapeHtml(contentType.title || contentType.slug)}</h1>
      <p>${say('Content Type in', 'Inhaltstyp in')} ${escapeHtml(course?.title || course?.path)}</p>`;

    const kindBadges = kind ? `
      ${infoRow(say('Submittable', 'Mit Abgabe'), kind.submittable ? badge(say('Yes', 'Ja'), 'success') : badge(say('No', 'Nein'), 'muted'))}
      ${infoRow(say('Can Have Children', 'Kann Untereinträge haben'), kind.has_descendants ? badge(say('Yes', 'Ja'), 'info') : badge(say('No', 'Nein'), 'muted'))}
      ${infoRow(say('Can Have Parent', 'Kann übergeordnet eingeordnet werden'), kind.has_ascendants ? badge(say('Yes', 'Ja'), 'info') : badge(say('No', 'Nein'), 'muted'))}
    ` : '';

    const detailsHtml = section(say('Content Type', 'Inhaltstyp'), `
      ${detailGrid(`
      ${infoRowCode('ID', contentType.id)}
      ${infoRowText(say('Content Kind', 'Inhaltsart'), localizedKindTitle(contentType.course_content_kind_id, kind?.title, uiLanguage()))}
      ${kindBadges}
    `)}
      <form id="editForm">
        ${formGroup(say('Title', 'Titel'), textInput('title', contentType.title, { placeholder: say('Content type title', 'Titel des Inhaltstyps') }))}
        ${formGroup('Slug', textInput('slug', contentType.slug, { required: true, pattern: '[a-z0-9_-]+', placeholder: 'content-type-slug' }))}
        ${formGroup(say('Color', 'Farbe'), this.renderColorField(color))}
        ${formGroup(say('Description', 'Beschreibung'), textareaInput('description', contentType.description, { placeholder: say('Content type description', 'Beschreibung des Inhaltstyps') }))}
        <div class="actions">
          <button type="submit">${say('Save Changes', 'Änderungen speichern')}</button>
          <button type="button" class="btn-secondary" data-action="refreshData">${say('Refresh', 'Aktualisieren')}</button>
        </div>
      </form>
    `);


    const scriptHtml = `
      var typeId = ${JSON.stringify(contentType.id)};
      var colorPicker = document.getElementById('colorPicker');
      var colorText = document.getElementById('colorText');
      ${this.colorFieldScript()}

      document.getElementById('editForm').addEventListener('submit', function(e) {
        e.preventDefault();
        vscode.postMessage({
          command: 'updateContentType',
          data: {
            typeId: typeId,
            updates: {
              title: document.getElementById('title').value,
              slug: document.getElementById('slug').value,
              color: colorText.value,
              description: document.getElementById('description').value
            }
          }
        });
      });

      function refreshData() {
        vscode.postMessage({ command: 'refresh', data: { typeId: typeId } });
      }

      ComputorWebview.registerActions({
        refreshData: refreshData,
        pickColor: function(dataset) { setColor(dataset.color); },
        toggleCustomColor: toggleCustomColor
      });
      ComputorWebview.onCommand('updateState', function() { location.reload(); });
    `;

    return this.renderPage({ title: say('Content Type', 'Inhaltstyp'), headerHtml, bodyHtml: detailsHtml, inlineScript: scriptHtml });
  }

  /**
   * The color picker, the preset palette and the user's own colors. The
   * browser's picker alone offered no list to choose from and no way to keep
   * a color for the next type (computor-org/issues#154).
   */
  private renderColorField(color: string): string {
    const presets = PRESET_CONTENT_TYPE_COLORS.map(preset => {
      const label = `${presetColorLabel(preset)} (${preset.hex})`;
      return `<button type="button" class="color-option" data-action="pickColor" data-color="${preset.hex}"`
        + ` title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" aria-pressed="false"`
        + ` style="background-color:${preset.hex}"></button>`;
    }).join('');

    // <input type="color"> takes nothing but #rrggbb; anything else (the
    // backend's default "green", rgb(), hsl()) is filled in by the script.
    const pickerValue = /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#000000';

    return `
      <div class="color-input-row">
        <input type="color" id="colorPicker" value="${escapeHtml(pickerValue)}" aria-label="${escapeHtml(say('Pick a color', 'Farbe auswählen'))}">
        <input type="text" id="colorText" name="color" value="${escapeHtml(color)}" placeholder="#000000">
      </div>
      <div class="color-palette-label">${escapeHtml(say('Preset colors', 'Vordefinierte Farben'))}</div>
      <div class="color-palette" role="group" aria-label="${escapeHtml(say('Preset colors', 'Vordefinierte Farben'))}">${presets}</div>
      <div class="color-palette-label">${escapeHtml(say('My colors', 'Meine Farben'))}</div>
      <div class="color-palette" id="customColors" role="group" aria-label="${escapeHtml(say('My colors', 'Meine Farben'))}"></div>
      <div class="color-palette-actions">
        <button type="button" class="btn secondary xs" id="customColorToggle" data-action="toggleCustomColor"></button>
      </div>
      <div class="hint">${escapeHtml(say(
        'Click a color to use it, then save. Colors you add to "My colors" are offered again for your other content types.',
        'Klicke auf eine Farbe, um sie zu verwenden, und speichere dann. Farben unter „Meine Farben“ stehen dir auch für deine anderen Inhaltstypen zur Verfügung.'
      ))}</div>`;
  }

  /** Client side of renderColorField. Expects colorPicker and colorText in scope. */
  private colorFieldScript(): string {
    const text = {
      add: say('Add to my colors', 'Zu meinen Farben hinzufügen'),
      remove: say('Remove from my colors', 'Aus meinen Farben entfernen'),
      isPreset: say('This color is already a preset', 'Diese Farbe ist bereits vordefiniert'),
      invalid: say('Not a color this page can show', 'Keine Farbe, die diese Seite darstellen kann'),
      empty: say('No colors of your own yet.', 'Noch keine eigenen Farben.')
    };

    return `
      var customColors = ${scriptJson(readCustomColors(this.context.globalState))};
      var colorLabels = ${scriptJson(text)};
      var customColorList = document.getElementById('customColors');
      var customColorToggle = document.getElementById('customColorToggle');
      var colorProbe = document.createElement('canvas').getContext('2d');

      // Let the browser parse whatever is in the text field (names, rgb(),
      // hsl(), short hex) into the #rrggbb that <input type="color"> needs.
      function toHex(value) {
        var color = String(value || '').trim();
        if (!color || !colorProbe) { return null; }
        if (window.CSS && CSS.supports && !CSS.supports('color', color)) { return null; }
        colorProbe.fillStyle = '#000000';
        colorProbe.fillStyle = color;
        var parsed = String(colorProbe.fillStyle);
        if (/^#[0-9a-f]{6}$/i.test(parsed)) { return parsed.toLowerCase(); }
        var rgb = parsed.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
        if (!rgb) { return null; }
        return '#' + [rgb[1], rgb[2], rgb[3]].map(function(n) {
          return ('0' + Number(n).toString(16)).slice(-2);
        }).join('');
      }

      function savedCustomColor(hex) {
        for (var i = 0; i < customColors.length; i++) {
          if (toHex(customColors[i]) === hex) { return customColors[i]; }
        }
        return null;
      }

      function refreshColorState() {
        var hex = toHex(colorText.value);
        var typed = colorText.value.trim() !== '';
        colorText.classList.toggle('invalid', typed && !hex);
        colorText.title = typed && !hex ? colorLabels.invalid : '';
        if (hex) { colorPicker.value = hex; }

        var isPreset = false;
        document.querySelectorAll('.color-option').forEach(function(option) {
          var active = !!hex && toHex(option.dataset.color) === hex;
          option.classList.toggle('active', active);
          option.setAttribute('aria-pressed', active ? 'true' : 'false');
          if (active && option.parentElement !== customColorList) { isPreset = true; }
        });

        var saved = hex ? savedCustomColor(hex) : null;
        customColorToggle.textContent = saved ? colorLabels.remove : colorLabels.add;
        customColorToggle.dataset.mode = saved ? 'remove' : 'add';
        customColorToggle.disabled = !hex || (isPreset && !saved);
        customColorToggle.title = isPreset && !saved ? colorLabels.isPreset : '';
      }

      function renderCustomColors() {
        customColorList.textContent = '';
        if (!customColors.length) {
          var empty = document.createElement('span');
          empty.className = 'hint';
          empty.textContent = colorLabels.empty;
          customColorList.appendChild(empty);
        }
        customColors.forEach(function(color) {
          var option = document.createElement('button');
          option.type = 'button';
          option.className = 'color-option';
          option.dataset.action = 'pickColor';
          option.dataset.color = color;
          option.title = color;
          option.setAttribute('aria-label', color);
          option.style.backgroundColor = color;
          customColorList.appendChild(option);
        });
        refreshColorState();
      }

      function setColor(color) {
        colorText.value = color;
        refreshColorState();
      }

      function toggleCustomColor() {
        var hex = toHex(colorText.value);
        if (!hex) { return; }
        var saved = savedCustomColor(hex);
        vscode.postMessage({
          command: saved ? 'removeCustomColor' : 'saveCustomColor',
          data: { color: saved || hex }
        });
      }

      colorPicker.addEventListener('input', function() { setColor(colorPicker.value); });
      colorText.addEventListener('input', refreshColorState);
      ComputorWebview.onCommand('customColors', function(data) {
        customColors = (data && data.colors) || [];
        renderCustomColors();
      });
      renderCustomColors();
    `;
  }

  protected async handleMessage(message: any): Promise<void> {
    switch (message.command) {
      case 'updateContentType':
        try {
          await this.apiService.updateCourseContentType(message.data.typeId, message.data.updates);
          notify.info(say('Content type updated successfully', 'Der Inhaltstyp wurde aktualisiert.'));

          if (this.treeDataProvider) {
            const courseData = this.currentData as { course: CourseList };
            this.treeDataProvider.updateNode('courseContentType', message.data.typeId, {
              ...message.data.updates,
              course_id: courseData?.course.id
            });
          } else {
            vscode.commands.executeCommand('computor.lecturer.refresh');
          }
        } catch (error) {
          showErrorWithSeverity(error as Error, say('Failed to update content type', 'Der Inhaltstyp konnte nicht aktualisiert werden'));
        }
        break;

      case 'refresh':
        if (message.data.typeId && this.panel) {
          try {
            const freshContentType = await this.apiService.getCourseContentType(message.data.typeId);
            if (freshContentType) {
              let kind = this.currentData?.contentKind;
              if (freshContentType.course_content_kind_id) {
                try {
                  const kinds = await this.apiService.getCourseContentKinds();
                  const freshKind = kinds.find(k => k.id === freshContentType.course_content_kind_id);
                  if (freshKind) { kind = freshKind; }
                } catch (error) {
                  console.error('Failed to refresh content kind:', error);
                }
              }

              this.currentData = { ...this.currentData, contentType: freshContentType, contentKind: kind };
              this.panel.webview.html = await this.getWebviewContent(this.currentData);
            }
          } catch (error) {
            notify.error(say(`Failed to refresh: ${error}`, `Aktualisieren fehlgeschlagen: ${error}`));
          }
        }
        break;

      case 'saveCustomColor':
      case 'removeCustomColor': {
        const color = typeof message.data?.color === 'string' ? message.data.color : '';
        const colors = message.command === 'saveCustomColor'
          ? await saveCustomColor(this.context.globalState, color)
          : await removeCustomColor(this.context.globalState, color);
        void this.panel?.webview.postMessage({ command: 'customColors', data: { colors } });
        break;
      }

      case 'deleteContentType':
        vscode.commands.executeCommand('computor.deleteCourseContentType', message.data);
        this.panel?.dispose();
        break;
    }
  }
}
