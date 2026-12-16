import { expect } from 'chai';
import * as path from 'path';
import * as vscode from 'vscode';
import { CourseContentTypeWebviewProvider } from '../../src/ui/webviews/CourseContentTypeWebviewProvider';
import { CUSTOM_COLORS_STATE_KEY, PRESET_CONTENT_TYPE_COLORS } from '../../src/utils/contentTypeColors';
import { setUiProfileLanguage } from '../../src/utils/uiLanguage';
import { SimpleMockMemento } from '../helpers/SimpleMockContext';
import { webviewPanels } from '../helpers/vscode-stub';

const root = path.resolve(__dirname, '../..');

const contentType = {
  id: 'type-1',
  slug: 'homework',
  title: 'Homework',
  color: 'green',
  course_id: 'course-1',
  course_content_kind_id: 'assignment'
};
const kind = { id: 'assignment', title: 'Assignment', submittable: true, has_descendants: false, has_ascendants: true };

describe('content type page colors (issues#154)', () => {
  let state: SimpleMockMemento;
  let provider: CourseContentTypeWebviewProvider;

  const open = async () => {
    const context = { extensionPath: root, extensionUri: vscode.Uri.file(root), subscriptions: [], globalState: state } as any;
    provider = new CourseContentTypeWebviewProvider(context, {} as any);
    await provider.show('Content Type: Homework', { contentType, course: { id: 'course-1', title: 'Course' }, contentKind: kind });
    return webviewPanels[webviewPanels.length - 1]!;
  };

  beforeEach(() => {
    state = new SimpleMockMemento();
    setUiProfileLanguage('en');
  });

  afterEach(() => setUiProfileLanguage(undefined));

  it('shows the preset palette under the color picker', async () => {
    const html = (await open()).webview.html;

    for (const preset of PRESET_CONTENT_TYPE_COLORS) {
      expect(html).to.contain(`data-action="pickColor" data-color="${preset.hex}"`);
    }
    expect(html).to.contain('Preset colors');
    expect(html).to.contain('My colors');
    expect(html).to.contain('id="customColorToggle"');
    // A name is kept in the text field; the picker gets hex once the script runs.
    expect(html).to.contain('id="colorText" name="color" value="green"');
    expect(html).to.contain('id="colorPicker" value="#000000"');
  });

  it('hands the user\'s own colors to the page', async () => {
    await state.update(CUSTOM_COLORS_STATE_KEY, ['#123456', '</script><b>']);
    const html = (await open()).webview.html;

    expect(html).to.contain('var customColors = ["#123456"];');
    expect(html).to.not.contain('<b>');
  });

  it('adds and removes a color of the user\'s own and tells the page', async () => {
    const panel = await open();

    panel.fireMessage({ command: 'saveCustomColor', data: { color: '#123456' } });
    await new Promise(resolve => setImmediate(resolve));
    expect(state.get(CUSTOM_COLORS_STATE_KEY)).to.deep.equal(['#123456']);
    expect(panel.posted[panel.posted.length - 1]).to.deep.equal({ command: 'customColors', data: { colors: ['#123456'] } });

    panel.fireMessage({ command: 'saveCustomColor', data: { color: 'javascript:alert(1)' } });
    await new Promise(resolve => setImmediate(resolve));
    expect(state.get(CUSTOM_COLORS_STATE_KEY)).to.deep.equal(['#123456']);

    panel.fireMessage({ command: 'removeCustomColor', data: { color: '#123456' } });
    await new Promise(resolve => setImmediate(resolve));
    expect(state.get(CUSTOM_COLORS_STATE_KEY)).to.deep.equal([]);
    expect(panel.posted[panel.posted.length - 1]).to.deep.equal({ command: 'customColors', data: { colors: [] } });
  });
});
