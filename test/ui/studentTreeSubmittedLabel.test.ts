import { expect } from 'chai';

import { StudentCourseContentTreeProvider } from '../../src/ui/tree/student/StudentCourseContentTreeProvider';
import { setUiProfileLanguage } from '../../src/utils/uiLanguage';

/**
 * What a screen reader hears for an assignment row says what its badge shows:
 * whether the last tested version was submitted, not merely whether anything
 * ever was (computor-org/issues#404).
 */
describe('student tree submitted label', () => {
  before(() => setUiProfileLanguage('en'));
  after(() => setUiProfileLanguage(undefined));

  function label(content: any): string {
    const provider: any = new StudentCourseContentTreeProvider(
      {} as any,
      { getCurrentCourseId: () => undefined } as any
    );
    const node = {
      children: new Map([['a', {
        children: new Map(),
        isUnit: false,
        courseContent: { id: 'a', title: 'Task', path: 'a', position: 1, ...content },
        submissionGroup: undefined,
        contentType: { id: 'type-a', course_content_kind_id: 'assignment', slug: 'assignment', title: 'Assignment' },
      }]]),
      isUnit: false,
    };
    const [item] = provider.createTreeItems(node) as any[];
    return String(item.accessibilityInformation?.label ?? '');
  }

  it('does not call a passing test submitted because an older version was', () => {
    const text = label({ submitted: true, result: { id: 'r', result: 1, submit: false } });
    expect(text).to.contain('last tested 100%');
    expect(text).to.contain('another version submitted');
    expect(text).to.not.match(/, submitted/);
  });

  it('calls the row submitted when the tested version is the submitted one', () => {
    const text = label({ submitted: true, result: { id: 'r', result: 1, submit: true } });
    expect(text).to.match(/, submitted/);
    expect(text).to.not.contain('another version');
  });
});
