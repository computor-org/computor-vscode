import { expect } from 'chai';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {
  courseScopeMessage,
  StudentCourseContentTreeProvider,
  StudentCourseScope
} from '../../src/ui/tree/student/StudentCourseContentTreeProvider';
import { setUiProfileLanguage } from '../../src/utils/uiLanguage';

describe('workspace course tree', () => {
  function fixture() {
    const requested: string[] = [];
    let cloned = 0;
    const courses = [
      { id: 'launch', title: 'Launched course', path: 'launch', organization_id: 'org', course_family_id: 'family' },
      { id: 'other', title: 'Other course', path: 'other', organization_id: 'org', course_family_id: 'family' }
    ];
    const api = {
      getStudentCourses: async () => courses,
      getStudentCourseContents: async (id: string) => { requested.push(id); return []; },
      getCourseContentKinds: async () => [],
      getCourseGitDescriptor: async () => ({ configured: true, student_repo_modes: ['managed'] }),
      getCourseRepository: async () => null,
      getOrganization: async () => ({ id: 'org', title: 'Organization', path: 'org' })
    };
    const tree = new StudentCourseContentTreeProvider(api as any, { getCurrentCourseId: () => undefined } as any);
    (tree as any).provisioning = {};
    (tree as any).setupCourseGitWithProgress = async () => { cloned++; };
    return { tree, requested, cloned: () => cloned, courses };
  }

  it('shows the launch course directly without organization/family drilldown or unrelated content requests', async () => {
    const { tree, requested } = fixture();
    tree.setWorkspaceCourse('launch');
    const roots = await tree.getChildren();
    expect(roots.map(item => item.id)).to.deep.equal(['course-launch']);
    expect(requested).to.deep.equal(['launch']);
  });

  it('opens course instructions without cloning its managed repository', async () => {
    const { tree, cloned } = fixture();
    tree.setWorkspaceCourse('launch');
    const roots = await tree.getChildren();
    await tree.getChildren(roots[0]);
    expect(cloned()).to.equal(0);
  });

  it('retargets an existing tree to a different course', async () => {
    const { tree, requested } = fixture();
    tree.setWorkspaceCourse('launch');
    await tree.getChildren();
    tree.setWorkspaceCourse('other');
    const roots = await tree.getChildren();
    expect(roots.map(item => item.id)).to.deep.equal(['course-other']);
    expect(requested).to.deep.equal(['launch', 'other']);
  });

  it('does not restore expanded assignments while opening instructions after a failed setup', async () => {
    const { tree } = fixture();
    (tree as any).expandedStates = { assignment: true };
    tree.setWorkspaceCourse('launch');
    const node = { children: new Map([['exercise', {
      children: new Map(), isUnit: false,
      courseContent: { id: 'assignment', title: 'Exercise', course_id: 'launch', path: 'exercise', position: 1 },
      contentType: { course_content_kind_id: 'assignment' }
    }]]) };
    const rendered = (tree as any).createTreeItems(node);
    expect(rendered[0].collapsibleState).to.equal(vscode.TreeItemCollapsibleState.Collapsed);
    await tree.setNodeExpanded('assignment', true);
    expect((tree as any).createTreeItems(node)[0].collapsibleState).to.equal(vscode.TreeItemCollapsibleState.Expanded);
  });

  it('does not expose another course when the requested course becomes inaccessible', async () => {
    const { tree, requested, courses } = fixture();
    tree.setWorkspaceCourse('launch');
    courses.splice(0, 1);
    const roots = await tree.getChildren();
    expect(roots.map(item => item.label)).to.deep.equal(['This course is no longer available.']);
    expect(requested).to.deep.equal([]);
  });

  it('keeps ordinary desktop grouping without prefetching every course contents', async () => {
    const { tree, requested } = fixture();
    const roots = await tree.getChildren();
    expect(roots.map(item => item.id)).to.deep.equal(['org-org']);
    expect(requested).to.deep.equal([]);
  });

  // computor-org/issues#623: a one-course view must not look like missing courses.
  describe('says which courses it leaves out', () => {
    function watched() {
      const built = fixture();
      const fired: Array<StudentCourseScope | undefined> = [];
      built.tree.onDidChangeCourseScope(scope => fired.push(scope));
      return { ...built, fired };
    }

    it('counts the other courses while it shows one', async () => {
      const { tree, fired } = watched();
      tree.setWorkspaceCourse('launch');
      await tree.getChildren();
      expect(tree.getCourseScope()).to.deep.equal({ shown: true, otherCourses: 1 });
      expect(fired).to.deep.equal([{ shown: true, otherCourses: 1 }]);
      expect(courseScopeMessage(tree.getCourseScope())).to.equal(
        'Showing 1 of your 2 courses. To switch, click ⇄ at the top of this view or the course name in the status bar.');
    });

    it('tells only once per change, not on every refresh', async () => {
      const { tree, fired } = watched();
      tree.setWorkspaceCourse('launch');
      await tree.getChildren();
      tree.refresh();
      await tree.getChildren();
      tree.setWorkspaceCourse('other');
      await tree.getChildren();
      expect(fired).to.deep.equal([{ shown: true, otherCourses: 1 }]);
    });

    it('still points to the others when the chosen course is gone', async () => {
      const { tree, courses } = watched();
      tree.setWorkspaceCourse('launch');
      courses.splice(0, 1);
      await tree.getChildren();
      expect(tree.getCourseScope()).to.deep.equal({ shown: false, otherCourses: 1 });
      expect(courseScopeMessage(tree.getCourseScope())).to.equal(
        'To switch, click ⇄ at the top of this view or the course name in the status bar.');
    });

    it('says nothing for a learner with a single course', async () => {
      const { tree, courses } = watched();
      courses.splice(1, 1);
      tree.setWorkspaceCourse('launch');
      await tree.getChildren();
      expect(tree.getCourseScope()).to.deep.equal({ shown: true, otherCourses: 0 });
      expect(courseScopeMessage(tree.getCourseScope())).to.equal(undefined);
    });

    it('says it in German for a German reader', () => {
      setUiProfileLanguage('de');
      try {
        expect(courseScopeMessage({ shown: true, otherCourses: 2 })).to.equal(
          'Hier siehst du 1 von deinen 3 Kursen. Zum Wechseln klicke oben in dieser Ansicht auf ⇄ oder in der Statusleiste auf den Kursnamen.');
      } finally {
        setUiProfileLanguage(undefined);
      }
    });

    it('says nothing while every course is listed', async () => {
      const { tree, fired } = watched();
      await tree.getChildren();
      expect(tree.getCourseScope()).to.equal(undefined);
      expect(fired).to.deep.equal([]);
      expect(courseScopeMessage(undefined)).to.equal(undefined);
    });
  });
});

describe('Switch Course contributions (computor-org/issues#623)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const switchCourse = 'computor.student.selectCourse';

  it('has an icon, for the Student view title bar', () => {
    const command = pkg.contributes.commands.find((c: { command: string }) => c.command === switchCourse);
    expect(command.icon).to.equal('$(arrow-swap)');
  });

  it('sits at the top of the Student view while it shows one of several courses', () => {
    const entry = pkg.contributes.menus['view/title'].find((m: { command: string }) => m.command === switchCourse);
    expect(entry.when).to.equal('view == computor.student.courses && computor.student.canSwitchCourse');
    expect(entry.group).to.match(/^navigation@/);
  });

  it('is on the course row\'s context menu, but not inline', () => {
    const entries = pkg.contributes.menus['view/item/context'].filter((m: { command: string }) => m.command === switchCourse);
    expect(entries).to.have.length(1);
    expect(entries[0].when).to.contain('viewItem =~ /^studentCourseRoot(\\.|$)/');
    expect(entries[0].when).to.contain('computor.student.canSwitchCourse');
    expect(entries[0].group).to.not.match(/^inline/);
  });
});
