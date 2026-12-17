import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import { env, UIKind, ViewColumn, webviewPanels } from '../helpers/vscode-stub';
import { SimpleMockMemento } from '../helpers/SimpleMockContext';
import {
  collectWelcomeFacts,
  mergeCourses,
  renderWelcomeBody,
  resolveWelcomeMessage,
  publicBackendUrl,
  WelcomeApi,
  WelcomeCourse,
  WelcomeModel
} from '../../src/ui/webviews/welcome/welcomeContent';
import { isWelcomeShownOnStartup, WelcomeWebviewProvider } from '../../src/ui/webviews/WelcomeWebviewProvider';
import { showMarkdownTextPreview } from '../../src/ui/webviews/markdownPreview';
import { codicon, codiconPaths, CodiconName } from '../../src/ui/webviews/welcome/codicons';
import { contentIconSvg } from '../../src/utils/contentIconSvg';
import { pickUiLanguage } from '../../src/utils/uiLanguage';

/**
 * The welcome page (computor-org/issues#374).
 *
 * The page is the first thing a student sees in a workspace, so what it says
 * is the behaviour: which sections appear for which account, that the other
 * edition (browser or desktop) is pointed at, and that the tutorial walks from
 * the Student view to a submission in order. The webview script only reports
 * clicks, so the allow-list behind those clicks is pinned here too.
 */

function model(overrides: Partial<WelcomeModel> = {}): WelcomeModel {
  return {
    signedIn: true,
    givenName: 'Ada',
    roles: ['student'],
    courses: [{ id: 'c1', title: 'Programming in Physics', roles: ['student'] }],
    inBrowser: false,
    showOnStartup: true,
    ...overrides
  };
}

function has(html: string, sectionId: string): boolean {
  return html.includes(`id="${sectionId}"`);
}

describe('welcome page content', () => {
  it('greets the user by name and welcomes them to their course', () => {
    const html = renderWelcomeBody(model());

    expect(html).to.contain('Welcome to Computor, Ada!');
    expect(html).to.contain('Welcome to your course!');
    expect(html).to.contain('Programming in Physics');
    expect(html).to.contain('<span class="badge badge-info xs">Student</span>');
    expect(html).to.contain('data-action="view" data-role="student"');
  });

  it('shows the Computor logo it is given, inline', () => {
    const html = renderWelcomeBody(model({ logoDataUri: 'data:image/png;base64,AAAA' }));

    expect(html).to.contain('<img class="welcome-logo" src="data:image/png;base64,AAAA" alt="Computor logo">');
  });

  it('escapes names and course titles', () => {
    const html = renderWelcomeBody(model({
      givenName: '<img src=x>',
      courses: [{ id: 'c1', title: '<script>alert(1)</script>', roles: ['student'] }]
    }));

    expect(html).to.not.contain('<script>alert(1)</script>');
    expect(html).to.not.contain('<img src=x>');
    expect(html).to.contain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('caps a long course list and counts the rest', () => {
    const courses = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, title: `Course ${i}`, roles: ['student' as const] }));
    const html = renderWelcomeBody(model({ courses }));

    expect(html.match(/class="welcome-course"/g)).to.have.length(8);
    expect(html).to.contain('…and 2 more.');
  });

  it('walks a student from the Student view to a submission, in order', () => {
    const html = renderWelcomeBody(model());

    expect(has(html, 'welcome-tutorial')).to.equal(true);
    const steps = ['Open the Student view.', 'Open your course.', 'Read the task.', 'Browse the files.',
      'Write your solution.', 'Test it.', 'Submit.'];
    const positions = steps.map(step => html.indexOf(`<strong>${step}</strong>`));
    expect(positions.every(position => position >= 0), 'every step is present').to.equal(true);
    expect([...positions].sort((a, b) => a - b)).to.deep.equal(positions);
    // The names on screen, so the steps can be followed without knowing VS Code.
    expect(html).to.contain('Computor Student');
    expect(html).to.contain('Test Assignment');
    expect(html).to.contain('Results');
    expect(html).to.contain('Commit Course');
  });

  it('names commands and views as VS Code shows them, and the role badge in the page language', () => {
    const german = renderWelcomeBody(model({ language: 'de', workbenchLanguage: 'de' }));
    expect(german).to.contain('<em>Aufgabe testen</em>');
    expect(german).to.contain('<strong>Ergebnisse</strong>');
    expect(german).to.not.contain('Test Assignment');
    expect(german).to.contain('>Studierende</span>');

    // An English VS Code shows English tooltips, so a German page names those.
    const mixed = renderWelcomeBody(model({ language: 'de' }));
    expect(mixed).to.contain('<em>Test Assignment</em>');
  });

  it('leaves the tutorial out for an account without a student role', () => {
    const html = renderWelcomeBody(model({ roles: ['lecturer'], courses: [] }));

    expect(has(html, 'welcome-tutorial')).to.equal(false);
  });

  it('links the three bundled student help pages', () => {
    const html = renderWelcomeBody(model());

    for (const page of ['student-course.md', 'student-unit.md', 'student-assignment.md']) {
      expect(html).to.contain(`data-action="help" data-page="${page}"`);
    }
  });

  it('explains the Git colours with samples in the theme colours', () => {
    const html = renderWelcomeBody(model());

    expect(has(html, 'welcome-git-colours')).to.equal(true);
    for (const sample of ['git-line added', 'git-line modified', 'git-line deleted', 'git-file untracked', 'git-file modified']) {
      expect(html).to.contain(`class="${sample}"`);
    }
    expect(html).to.contain('<span class="git-letter">M</span>');
  });

  describe('anchored on the icons a row really shows (computor-org/issues#526)', () => {
    const rowPicture = fs.readFileSync(path.join(process.cwd(), 'media/welcome/assignment-row.svg'), 'utf8').trim();

    it('draws each icon a step names next to its tooltip text', () => {
      const html = renderWelcomeBody(model());

      const named: Array<[CodiconName, string]> = [['open-preview', 'Show README Preview'], ['git-commit', 'Commit Assignment'],
        ['beaker', 'Test Assignment'], ['cloud-upload', 'Submit'], ['comment-discussion', 'Show Messages'], ['book', 'Show Description']];
      for (const [icon, label] of named) {
        expect(html, label).to.contain(`${codicon(icon)}<em>${label}</em>`);
      }
      expect(html).to.contain(`${codicon('book')} <strong>Computor Student</strong>`);
    });

    it('shows the row picture without a numbered action list, and names each icon in its step', () => {
      const html = renderWelcomeBody(model({ rowPictureSvg: rowPicture }));

      expect(html).to.contain('Point to an assignment or focus its row to show its action icons.');
      expect(html).to.contain(rowPicture);
      expect(html).to.not.contain('welcome-row-legend');
      expect(html).to.not.contain('welcome-callout');
      const order = ['Show README Preview', 'Test Assignment', 'Submit']
        .map(label => html.indexOf(`<em>${label}</em>`));
      expect(order.every(position => position >= 0)).to.equal(true);
      expect([...order].sort((a, b) => a - b)).to.deep.equal(order);
    });

    it('leaves the picture out when the picture cannot be read', () => {
      const html = renderWelcomeBody(model());

      expect(html).to.not.contain('welcome-row-picture');
      expect(html).to.not.contain('welcome-callout letter');
      expect(html).to.contain('<em>Test Assignment</em>');
    });

    it('explains the row marks with the markers the tree draws, and what done looks like', () => {
      const html = renderWelcomeBody(model({ language: 'de' }));

      expect(has(html, 'welcome-marks')).to.equal(true);
      const done = contentIconSvg('#FFFF00', 'square', 'success-submitted');
      expect(html).to.contain(`${done}</span></div><p><strong>Erledigt:</strong> alle Tests bestanden und abgegeben.</p>`);
      expect(html).to.contain('wenn ihr Quadrat das grüne Doppelhäkchen trägt');
      for (const badge of ['success', 'failure', 'failure-submitted', 'submitted'] as const) {
        expect(html, badge).to.contain(contentIconSvg('#FFFF00', 'square', badge));
      }
      expect(html).to.contain(contentIconSvg('#00FF00', 'circle'));
      expect(html).to.contain('<code>(1)(1) 100%</code>');
      expect(html).to.contain('<code>●</code> <code>↑</code> <code>⚠</code>');
    });

    it('keeps the Git colours and the other edition below a More heading', () => {
      const html = renderWelcomeBody(model());

      const more = html.indexOf('id="welcome-more"');
      expect(more).to.be.greaterThan(html.indexOf('id="welcome-marks"'));
      expect(more).to.be.greaterThan(html.indexOf('id="welcome-help"'));
      for (const below of ['welcome-git-colours', 'welcome-browser', 'welcome-credits']) {
        expect(html.indexOf(`id="${below}"`), below).to.be.greaterThan(more);
      }
    });
  });

  describe('the other edition', () => {
    it('in the browser, points to desktop VS Code and names this backend', () => {
      const html = renderWelcomeBody(model({ inBrowser: true, backendUrl: 'https://computor.example/api' }));

      expect(has(html, 'welcome-desktop')).to.equal(true);
      expect(has(html, 'welcome-browser')).to.equal(false);
      expect(html).to.contain('data-link="marketplace"');
      expect(html).to.contain('<code>https://computor.example/api</code>');
      expect(html).to.contain('Computor: Login');
    });

    it('on the desktop, points to browser workspaces on the website', () => {
      const html = renderWelcomeBody(model({ inBrowser: false, webUrl: 'https://computor.example' }));

      expect(has(html, 'welcome-browser')).to.equal(true);
      expect(has(html, 'welcome-desktop')).to.equal(false);
      expect(html).to.contain('data-link="workspaces"');
    });

    it('offers no website button when the web app address is unknown', () => {
      const html = renderWelcomeBody(model({ inBrowser: false, webUrl: undefined }));

      expect(has(html, 'welcome-browser')).to.equal(true);
      expect(html).to.not.contain('data-link="workspaces"');
    });

    it('in the browser, says desktop VS Code works on when no online workspace is free (computor-org/issues#366)', () => {
      const html = renderWelcomeBody(model({ inBrowser: true, backendUrl: 'https://computor.example/api' }));

      expect(html).to.contain('Tests and submissions run on the server there too');
      expect(html).to.contain('Python');
    });
  });

  // computor-org/issues#366: one way in for desktop VS Code, shown in both editions.
  describe('connecting desktop VS Code', () => {
    const signedOut: Partial<WelcomeModel> = { signedIn: false, givenName: undefined, roles: [], courses: [] };

    function section(html: string, id: string): string {
      const start = html.indexOf(`id="${id}"`);
      return html.slice(start, html.indexOf('<div class="section"', start + 1) >>> 0);
    }

    it('signed out on the desktop, walks through backend, sign-in and account with buttons for each', () => {
      const html = section(renderWelcomeBody(model({ ...signedOut, inBrowser: false, backendUrl: 'http://localhost:8000' })), 'welcome-sign-in');

      expect(html).to.contain('Computor: Change Backend URL');
      expect(html).to.contain(`<code>${publicBackendUrl}</code> for computor.at`);
      expect(html).to.not.contain('localhost');
      expect(html).to.contain('Computor: Login');
      expect(html).to.contain('same account as on the Computor website');
      expect(html).to.contain('No account yet?');
      expect(html).to.contain('data-action="login"');
      expect(html).to.contain('data-action="setBackend"');
      expect(html).to.contain('data-link="website"');
      expect(html).to.not.contain('Install Visual Studio Code');
    });

    it('names the backend this window is already set to', () => {
      const html = renderWelcomeBody(model({ ...signedOut, inBrowser: false, backendUrl: 'https://code.example.org/api/' }));

      expect(html).to.contain('<code>https://code.example.org/api</code>');
      expect(html).to.not.contain('for computor.at');
    });

    it('shares its steps with the browser edition, which adds the installation', () => {
      const desktop = section(renderWelcomeBody(model({ ...signedOut, inBrowser: false, backendUrl: 'https://computor.example/api' })), 'welcome-sign-in');
      const browser = section(renderWelcomeBody(model({ inBrowser: true, backendUrl: 'https://computor.example/api' })), 'welcome-desktop');
      const steps = (html: string) => [...html.matchAll(/<li>(.*?)<\/li>/g)].map(match => match[1]);

      expect(steps(browser)).to.have.length(4);
      expect(steps(browser).slice(2)).to.deep.equal(steps(desktop).slice(0, 2));
      expect(steps(browser)[0]).to.contain('Install Visual Studio Code and Git');
      expect(browser).to.not.contain('No account yet?');
    });

    it('keeps a signed-out browser window to the sign-in button', () => {
      const html = section(renderWelcomeBody(model({ ...signedOut, inBrowser: true })), 'welcome-sign-in');

      expect(html).to.contain('data-action="login"');
      expect(html).to.not.contain('data-action="setBackend"');
    });

    it('speaks German before sign-in when asked to', () => {
      const html = renderWelcomeBody(model({ ...signedOut, inBrowser: false, language: 'de' }));

      expect(html).to.contain('Backend-URL festlegen');
      expect(html).to.contain(`gib für computor.at <code>${publicBackendUrl}</code> ein`);
      expect(html).to.contain('mit demselben Konto wie auf der Computor-Website');
    });

    it('in a hosted workspace, gives the public address instead of the internal backend', () => {
      const html = section(renderWelcomeBody(model({ inBrowser: true, backendUrl: 'http://computor-api', webUrl: 'https://computor.example' })), 'welcome-desktop');

      expect(html).to.contain('<code>https://computor.example/api</code>');
      expect(html).to.not.contain('computor-api');
    });

    it('in a hosted workspace without a known web address, falls back to the general step', () => {
      const html = section(renderWelcomeBody(model({ inBrowser: true, backendUrl: 'http://computor-api' })), 'welcome-desktop');

      expect(html).to.not.contain('computor-api');
      expect(html).to.contain(`<code>${publicBackendUrl}</code> for computor.at`);
    });

    it('names the Welcome command as the German Command Palette does', () => {
      const html = renderWelcomeBody(model({ language: 'de', workbenchLanguage: 'de', inBrowser: true }));

      expect(html).to.contain('<strong>Computor: Willkommen und Hilfe</strong>');
      expect(html).to.not.contain('Welcome and Help');
      expect(html).to.contain('den Befehl <strong>Computor: Anmelden</strong>');
      expect(html).to.contain('den Befehl <strong>Computor: Backend-URL ändern</strong>');
      expect(html).to.not.contain('Change Backend URL');
    });
  });

  describe('help for tutors and lecturers', () => {
    it('is not shown to a student', () => {
      expect(has(renderWelcomeBody(model()), 'welcome-staff')).to.equal(false);
    });

    it('gives a tutor the bundled tutor pages', () => {
      const html = renderWelcomeBody(model({ roles: ['tutor'] }));

      expect(has(html, 'welcome-staff')).to.equal(true);
      expect(html).to.contain('data-page="tutor-course.md"');
      expect(html).to.contain('data-page="tutor-assignment.md"');
      expect(html).to.not.contain('data-link="lecturerGuide"');
    });

    it('opens on the teaching views and keeps how students work below More (computor-org/issues#541)', () => {
      const html = renderWelcomeBody(model({ roles: ['student', 'tutor'] }));

      const staff = html.indexOf('id="welcome-staff"');
      const more = html.indexOf('id="welcome-more"');
      expect(staff).to.be.greaterThan(html.indexOf('id="welcome-courses"'));
      expect(more).to.be.greaterThan(staff);
      for (const below of ['welcome-tutorial', 'welcome-marks', 'welcome-help']) {
        expect(html.indexOf(`id="${below}"`), below).to.be.greaterThan(more);
      }
      expect(html).to.contain('How students work');
      expect(html).to.not.contain('Start working on an assignment');
      expect(html).to.contain('Courses &amp; Members');
      expect(html).to.contain('class="btn" data-action="view" data-role="tutor"');
      expect(html).to.contain('class="btn secondary" data-action="view" data-role="student"');
    });

    it('in German, introduces the teaching views and how students work', () => {
      const html = renderWelcomeBody(model({ roles: ['student', 'tutor', 'lecturer'], language: 'de' }));

      expect(html).to.contain('So arbeiten Studierende');
      expect(html).to.not.contain('Mit einer Aufgabe beginnen');
      expect(html).to.contain('Lehrende');
      expect(html).to.not.contain('How students work');
      expect(html.indexOf('id="welcome-staff"')).to.be.lessThan(html.indexOf('id="welcome-more"'));
    });

    it('names the teaching views as a German VS Code shows them', () => {
      const html = renderWelcomeBody(model({ roles: ['tutor', 'lecturer'], language: 'de', workbenchLanguage: 'de' }));

      expect(html).to.contain('<strong>Kurse und Teilnehmende</strong>');
      expect(html).to.contain('<strong>Computor Lehrende</strong>');
      expect(html).to.not.contain('Courses &amp; Members');
      expect(html).to.not.contain('Computor Lecturer');
    });

    it('adds the lecturer guides for a lecturer', () => {
      const html = renderWelcomeBody(model({ roles: ['tutor', 'lecturer'] }));

      expect(html).to.contain('data-link="lecturerGuide"');
      expect(html).to.contain('data-link="teacherGuide"');
      expect(html).to.contain('Computor Lecturer');
    });
  });

  it('before sign-in, offers to sign in and still shows the tutorial', () => {
    const html = renderWelcomeBody(model({ signedIn: false, givenName: undefined, roles: [], courses: [] }));

    expect(html).to.contain('Welcome to Computor!');
    expect(html).to.contain('data-action="login"');
    expect(has(html, 'welcome-tutorial')).to.equal(true);
    expect(html).to.not.contain('class="welcome-courses"');
  });

  it('credits the developers and the sponsor', () => {
    const html = renderWelcomeBody(model({ version: '2027.3.2' }));

    expect(has(html, 'welcome-credits')).to.equal(true);
    expect(html).to.contain('Maximilian Mandlez');
    expect(html).to.contain('Graz University of Technology');
    expect(html).to.contain('netidee');
    expect(html).to.contain('project 8012');
    expect(html).to.contain('MIT license');
    expect(html).to.contain('data-link="contributors"');
    expect(html).to.contain('Computor extension 2027.3.2');
  });

  it('reflects the startup choice in its checkbox', () => {
    expect(renderWelcomeBody(model({ showOnStartup: true }))).to.contain('id="show-on-startup" checked');
    expect(renderWelcomeBody(model({ showOnStartup: false }))).to.not.contain('id="show-on-startup" checked');
  });

  // computor-org/issues#527 and #458.
  describe('in German, for a launched course', () => {
    const launched = () => model({
      language: 'de',
      launch: { title: 'Data Science mit Python – Grundlagen', startHere: 'Woche 1 → Mathematische Konstanten' }
    });

    it('speaks German throughout and keeps the labels VS Code shows', () => {
      const html = renderWelcomeBody(launched());

      expect(html).to.contain('Willkommen bei Computor, Ada!');
      const steps = ['Öffne die Student-Ansicht.', 'Dein Kurs ist schon geöffnet.', 'Lies die Aufgabe.', 'Sieh dir die Dateien an.',
        'Schreib deine Lösung.', 'Teste sie.', 'Gib ab.'];
      const positions = steps.map(step => html.indexOf(`<strong>${step}</strong>`));
      expect(positions.every(position => position >= 0), 'every step is present').to.equal(true);
      expect([...positions].sort((a, b) => a - b)).to.deep.equal(positions);
      for (const english of ['Welcome to', 'Start working on an assignment', 'Help pages', 'You see', 'About Computor', 'Show this page']) {
        expect(html, english).to.not.contain(english);
      }
      expect(html).to.contain('<em>Test Assignment</em>');
      expect(html).to.contain('<em>Submit</em>');
    });

    it('says the course is open in step 2, adds no callout, and does not offer the open Student view again', () => {
      const html = renderWelcomeBody(launched());

      expect(html).to.contain('<strong>Dein Kurs ist schon geöffnet.</strong>');
      expect(html).to.not.contain('ist links schon geöffnet');
      expect(html).to.not.contain('Beginne mit');
      expect(html).to.not.contain('Öffne deinen Kurs.');
      expect(html).to.not.contain('data-action="view" data-role="student"');
    });

    it('names no start pointer for a returning learner either; the course text carries it (computor-org/issues#525)', () => {
      const html = renderWelcomeBody(model({
        language: 'de',
        launch: { title: 'Grundlagen', startHere: 'Woche 3 → Beta-Absorption', resume: true }
      }));
      expect(html).to.not.contain('Weiter mit');
      expect(html).to.not.contain('Beta-Absorption');
    });

    it('offers course Messages and technical support without assuming who answers', () => {
      const html = renderWelcomeBody(launched());
      expect(html).to.contain('um in diesem Kurs um Hilfe zu bitten.');
      expect(html).to.contain('data-action="reportProblem"');
      expect(html).to.contain('Bei einem technischen Problem mit Computor selbst');
      expect(html).to.not.contain('@lena');
      expect(html).to.not.contain('keine menschlichen');
    });
  });

  it('in English, replaces step 2 for a launched course and offers course help', () => {
    const html = renderWelcomeBody(model({ launch: { title: 'Grundlagen', startHere: 'Week 1 → Constants' } }));

    expect(html).to.contain('<strong>Your course is already open.</strong>');
    expect(html).to.not.contain('<strong>Open your course.</strong>');
    expect(html).to.not.contain('Start with <strong>');
    expect(html).to.contain('to ask for help in this course.');
    expect(html).to.not.contain('lecturer and tutors');
  });

  // computor-org/issues#623: the Student view shows one course; the page says how to reach the others.
  describe('switching courses', () => {
    const twoCourses: WelcomeCourse[] = [
      { id: 'c1', title: 'Programming in Physics', roles: ['student'] },
      { id: 'c2', title: 'Data Science', roles: ['student'] }
    ];

    it('in a launched workspace, says the view shows one course and how to switch, with a button', () => {
      const html = renderWelcomeBody(model({ courses: twoCourses, launch: { title: 'Programming in Physics' } }));

      expect(html).to.contain('The Student view shows one course at a time, now <strong>Programming in Physics</strong>.');
      expect(html).to.contain('click the course name in the status bar at the bottom left');
      expect(html).to.contain(`${codicon('arrow-swap')}<em>Switch Course</em>`);
      expect(html).to.contain('at the top of <strong>Computor Student</strong>');
      expect(html).to.contain('data-action="switchCourse"');
      expect(html).to.contain('The view shows only this course; <em>Your courses</em> above says how to switch.');
    });

    it('in German, names the command as a German VS Code shows it', () => {
      const html = renderWelcomeBody(model({
        language: 'de', workbenchLanguage: 'de', courses: twoCourses, launch: { title: 'Programmieren in der Physik' }
      }));

      expect(html).to.contain('Die Student-Ansicht zeigt jeweils einen Kurs, gerade <strong>Programmieren in der Physik</strong>.');
      expect(html).to.contain(`${codicon('arrow-swap')}<em>Kurs wechseln</em>`);
      expect(html).to.contain('oben in <strong>Computor Studierende</strong>');
      expect(html).to.contain('>Kurs wechseln</button>');
      expect(html).to.contain('wie du wechselst, steht oben unter <em>Deine Kurse</em>.');
    });

    it('says nothing about switching with a single student course, or while every course is listed', () => {
      const tutoring: WelcomeCourse[] = [twoCourses[0]!, { id: 'c3', title: 'Tutorial', roles: ['tutor'] }];
      for (const html of [
        renderWelcomeBody(model({ launch: { title: 'Programming in Physics' } })),
        renderWelcomeBody(model({ roles: ['student', 'tutor'], courses: tutoring, launch: { title: 'Programming in Physics' } })),
        renderWelcomeBody(model({ courses: twoCourses }))
      ]) {
        expect(html).to.not.contain('data-action="switchCourse"');
        expect(html).to.not.contain('one course at a time');
        expect(html).to.not.contain('says how to switch');
      }
    });
  });

  it('offers course help when the course is unknown, and a ticket only when signed in', () => {
    const html = renderWelcomeBody(model());
    expect(html).to.contain('to ask for help in this course.');
    expect(html).to.contain('data-action="reportProblem"');

    const signedOut = renderWelcomeBody(model({ signedIn: false, givenName: undefined, roles: [], courses: [] }));
    expect(signedOut).to.not.contain('data-action="reportProblem"');
  });
});

describe('collectWelcomeFacts', () => {
  function api(overrides: Partial<WelcomeApi> = {}, calls: string[] = []): WelcomeApi {
    const record = <T>(name: string, value: T) => async () => { calls.push(name); return value; };
    return {
      getUserAccount: record('account', { given_name: ' Ada ' }),
      getUserViews: record('views', ['student', 'tutor']),
      getStudentCourses: record('student', [{ id: 'c1', title: 'Physics', path: 'physics' }]),
      getTutorCourses: record('tutor', [{ id: 'c1', title: 'Physics' }, { id: 'c2', title: null, path: 'algebra' }]),
      getLecturerCourses: record('lecturer', [{ id: 'c2', title: 'Algebra' }]),
      getInstanceInfo: record('info', { web_url: 'https://computor.example/' }),
      getCourse: record('course', { title: 'Grundlagen', language_code: 'de', public: true }),
      getStudentCourseContents: record('contents', [
        { id: 'u1', path: 'woche_1', title: 'Week 1', position: 1, course_content_kind_id: 'unit' },
        { id: 'a1', path: 'woche_1.konstanten', title: 'Mathematische Konstanten', position: 1, course_content_kind_id: 'assignment',
          deployment: { deployment_status: 'deployed' } }
      ] as any),
      ...overrides
    };
  }

  it('reports a signed-out window as such', async () => {
    expect(await collectWelcomeFacts(undefined)).to.deep.equal({ signedIn: false, roles: [], courses: [] });
  });

  it('lists each course once, with every role the user has in it', async () => {
    const facts = await collectWelcomeFacts(api());

    expect(facts.givenName).to.equal('Ada');
    expect(facts.roles).to.deep.equal(['student', 'tutor']);
    expect(facts.courses).to.deep.equal([
      { id: 'c1', title: 'Physics', roles: ['student', 'tutor'] },
      { id: 'c2', title: 'algebra', roles: ['tutor'] }
    ]);
    expect(facts.webUrl).to.equal('https://computor.example');
  });

  it('merges role lists by persisted course position, with stable legacy and tie fallbacks', () => {
    const byRole = {
      student: [
        { id: 'legacy-null', title: null, path: 'Fallback title', position: null },
        { id: 'last', title: 'A positioned course', position: 20 },
        { id: 'tie-b', title: 'Same title', position: 10 },
        { id: 'legacy-b', title: 'Beta' }
      ],
      tutor: [
        { id: 'tie-a', title: 'Same title', position: 10 },
        { id: 'first', title: 'Z positioned course', position: 0 },
        { id: 'last', title: 'A positioned course', position: 20 },
        { id: 'legacy-a', title: 'Alpha', position: null }
      ],
      lecturer: []
    };
    const courses = mergeCourses(byRole);
    expect(courses.map(course => course.id)).to.deep.equal([
      'first', 'tie-a', 'tie-b', 'last', 'legacy-a', 'legacy-b', 'legacy-null'
    ]);
    expect(courses.find(course => course.id === 'last')?.roles).to.deep.equal(['student', 'tutor']);
    expect(courses.find(course => course.id === 'legacy-null')?.title).to.equal('Fallback title');
  });

  it('asks only for the course lists of roles the user has', async () => {
    const calls: string[] = [];
    await collectWelcomeFacts(api({}, calls));

    expect(calls).to.not.include('lecturer');
  });

  it('still opens when parts of the backend fail', async () => {
    const facts = await collectWelcomeFacts(api({
      getUserAccount: async () => { throw new Error('down'); },
      getStudentCourses: async () => { throw new Error('down'); },
      getInstanceInfo: async () => undefined
    }));

    expect(facts.signedIn).to.equal(true);
    expect(facts.givenName).to.equal(undefined);
    expect(facts.courses.map(course => course.id)).to.deep.equal(['c1', 'c2']);
    expect(facts.webUrl).to.equal(undefined);
  });

  it('reads neither a course nor its contents without a launched course, and stays English', async () => {
    const calls: string[] = [];
    const facts = await collectWelcomeFacts(api({}, calls));

    expect(calls).to.not.include('course');
    expect(calls).to.not.include('contents');
    expect(facts.launch).to.equal(undefined);
    expect(facts.language).to.equal('en');
  });

  it('describes the launched course in the reading language, not the course\'s, with where to start', async () => {
    expect((await collectWelcomeFacts(api(), 'c1')).language).to.equal('en');
    const facts = await collectWelcomeFacts(api({
      getUserAccount: async () => ({ given_name: 'Ada', effective_language: 'de' })
    }), 'c1');

    expect(facts.language).to.equal('de');
    expect(facts.launch).to.deep.equal({
      title: 'Grundlagen',
      startHere: 'Woche 1 → Mathematische Konstanten',
      resume: false
    });
  });

  it('keeps course help neutral unless the learner enrolled themselves', async () => {
    for (const [publicCourse, enrollment] of [
      [true, async () => ({ self_registered: false })],
      [false, async () => undefined],
      [undefined, async () => { throw new Error('404'); }]
    ] as const) {
      const facts = await collectWelcomeFacts(api({
        getCourse: async () => ({ title: 'Grundlagen', language_code: 'en', public: publicCourse }),
        getOwnSelfEnrollment: enrollment
      }), 'c1');
      const html = renderWelcomeBody(model(facts));
      expect(html).to.contain('to ask for help in this course.');
      expect(html).to.not.contain('@lena');
      expect(html).to.not.contain('human tutors');
    }
  });

  it('names Lena, not lecturers and tutors, for a self-enrolled course, in German for a German reader', async () => {
    const enrolled = api({ getOwnSelfEnrollment: async () => ({ self_registered: true }) });
    const english = renderWelcomeBody(model(await collectWelcomeFacts(enrolled, 'c1')));
    expect(english).to.contain('Ask Lena, the AI tutor');
    expect(english).to.contain('<code>@lena</code>');
    expect(english).to.not.contain('ask for help in this course');

    const german = renderWelcomeBody(model(await collectWelcomeFacts(api({
      getUserAccount: async () => ({ profile: { language_code: 'de' } }),
      getOwnSelfEnrollment: async () => ({ self_registered: true })
    }), 'c1')));
    expect(german).to.contain('Frag Lena, die KI-Tutorin');
    expect(german).to.contain('<code>@lena</code>');
    expect(german).to.contain('Dein Kurs ist schon geöffnet.');
    expect(german).to.not.contain('Stuck?');
  });

  it('lets the learner\'s own language win over the course language', async () => {
    const facts = await collectWelcomeFacts(api({
      getUserAccount: async () => ({ given_name: 'Ada', profile: { language_code: 'en' } })
    }), 'c1');

    expect(facts.language).to.equal('en');
    expect(facts.launch?.startHere).to.equal('Week 1 → Mathematische Konstanten');
  });

  it('keeps the launched course when the course cannot be read', async () => {
    const facts = await collectWelcomeFacts(api({ getCourse: async () => { throw new Error('down'); } }), 'c1');

    expect(facts.launch?.title).to.equal('Physics');
  });

  it('uses only an http(s) web app address', async () => {
    const facts = await collectWelcomeFacts(api({ getInstanceInfo: async () => ({ web_url: 'javascript:alert(1)' }) }));

    expect(facts.webUrl).to.equal(undefined);
  });
});

describe('resolveWelcomeMessage', () => {
  const signedIn = model({ roles: ['student', 'tutor'], webUrl: 'https://computor.example' });

  for (const [selected, display, suffix, anchor] of [
    ['de', 'en', '_de', 'leitfaden-für-lehrende'],
    ['en', 'de', '', 'lecturer-guide'],
    ['fr', 'fr', '', 'lecturer-guide']
  ]) {
    it(`opens documentation in the resolved reading language for ${selected}`, () => {
      const reader = model({ language: pickUiLanguage(selected, undefined, display) });
      const guide = `user-guide${suffix}.md`;
      const intent = resolveWelcomeMessage({ command: 'link', data: { key: 'lecturerGuide' } }, reader);
      expect(intent).to.deep.equal({
        kind: 'link', url: `https://github.com/computor-org/computor-vscode/blob/main/docs/${guide}#${anchor}`
      });
      const headings = fs.readFileSync(path.join(__dirname, '../../docs', guide), 'utf8')
        .split('\n').filter(line => /^#{1,6} /.test(line))
        .map(line => line.replace(/^#{1,6} /, '').toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replace(/ /g, '-'));
      expect(headings).to.include(decodeURIComponent(new URL((intent as { url: string }).url).hash.slice(1)));
      expect(resolveWelcomeMessage({ command: 'link', data: { key: 'teacherGuide' } }, reader)).to.deep.equal({
        kind: 'link', url: `https://github.com/computor-org/computor-backend/blob/main/docs/teacher-guide${suffix}.md`
      });
    });
  }

  it('opens bundled help pages and nothing else', () => {
    expect(resolveWelcomeMessage({ command: 'help', data: { page: 'student-unit.md' } }, signedIn))
      .to.deep.equal({ kind: 'help', page: 'student-unit.md' });
    expect(resolveWelcomeMessage({ command: 'help', data: { page: 'tutor-course.md' } }, signedIn))
      .to.deep.equal({ kind: 'help', page: 'tutor-course.md' });
    expect(resolveWelcomeMessage({ command: 'help', data: { page: '../../package.json' } }, signedIn)).to.equal(undefined);
  });

  it('opens links by key, never a URL from the page', () => {
    expect(resolveWelcomeMessage({ command: 'link', data: { key: 'marketplace' } }, signedIn))
      .to.deep.equal({ kind: 'link', url: 'https://marketplace.visualstudio.com/items?itemName=computor-org.computor' });
    expect(resolveWelcomeMessage({ command: 'link', data: { key: 'workspaces' } }, signedIn))
      .to.deep.equal({ kind: 'link', url: 'https://computor.example/workspaces' });
    for (const key of ['https://example.org', 'toString', '__proto__', undefined]) {
      expect(resolveWelcomeMessage({ command: 'link', data: { key } }, signedIn)).to.equal(undefined);
    }
    expect(resolveWelcomeMessage({ command: 'link', data: { key: 'workspaces' } }, model({ webUrl: undefined }))).to.equal(undefined);
  });

  it('opens only the views of roles the user has', () => {
    expect(resolveWelcomeMessage({ command: 'view', data: { role: 'tutor' } }, signedIn)).to.deep.equal({ kind: 'view', role: 'tutor' });
    expect(resolveWelcomeMessage({ command: 'view', data: { role: 'lecturer' } }, signedIn)).to.equal(undefined);
  });

  it('offers sign-in only while signed out', () => {
    expect(resolveWelcomeMessage({ command: 'login' }, signedIn)).to.equal(undefined);
    expect(resolveWelcomeMessage({ command: 'login' }, model({ signedIn: false }))).to.deep.equal({ kind: 'login' });
  });

  it('offers to set the backend URL only while signed out', () => {
    expect(resolveWelcomeMessage({ command: 'setBackend' }, signedIn)).to.equal(undefined);
    expect(resolveWelcomeMessage({ command: 'setBackend' }, model({ signedIn: false }))).to.deep.equal({ kind: 'setBackend' });
    expect(resolveWelcomeMessage({ command: 'link', data: { key: 'website' } }, model({ signedIn: false })))
      .to.deep.equal({ kind: 'link', url: 'https://computor.at' });
  });

  it('stores a startup choice only when it is a boolean', () => {
    expect(resolveWelcomeMessage({ command: 'showOnStartup', data: { value: false } }, signedIn))
      .to.deep.equal({ kind: 'showOnStartup', value: false });
    expect(resolveWelcomeMessage({ command: 'showOnStartup', data: { value: 'no' } }, signedIn)).to.equal(undefined);
  });

  it('switches course only while the Student view shows one of several courses', () => {
    const courses: WelcomeCourse[] = [
      { id: 'c1', title: 'Programming in Physics', roles: ['student'] },
      { id: 'c2', title: 'Data Science', roles: ['student'] }
    ];
    const launch = { title: 'Programming in Physics' };
    expect(resolveWelcomeMessage({ command: 'switchCourse' }, model({ courses, launch }))).to.deep.equal({ kind: 'switchCourse' });
    expect(resolveWelcomeMessage({ command: 'switchCourse' }, model({ courses }))).to.equal(undefined);
    expect(resolveWelcomeMessage({ command: 'switchCourse' }, model({ launch }))).to.equal(undefined);
    expect(resolveWelcomeMessage({ command: 'switchCourse' }, model({ courses, launch, signedIn: false }))).to.equal(undefined);
  });

  it('opens a support ticket only while signed in', () => {
    expect(resolveWelcomeMessage({ command: 'reportProblem' }, signedIn)).to.deep.equal({ kind: 'reportProblem' });
    expect(resolveWelcomeMessage({ command: 'reportProblem' }, model({ signedIn: false }))).to.equal(undefined);
  });

  it('ignores anything else', () => {
    for (const message of [undefined, null, 'help', { command: 'runCommand', data: { id: 'workbench.action.quit' } }]) {
      expect(resolveWelcomeMessage(message, signedIn)).to.equal(undefined);
    }
  });
});

describe('WelcomeWebviewProvider', () => {
  /** The real extension root, so the page inlines its real assets and logo. */
  const extensionRoot = path.resolve(__dirname, '../..');
  const extensionUri = { fsPath: extensionRoot, path: extensionRoot, scheme: 'file' };

  const fakeApi: WelcomeApi = {
    getUserAccount: async () => ({ given_name: 'Ada' }),
    getUserViews: async () => ['student'],
    getStudentCourses: async () => [{ id: 'c1', title: 'Programming in Physics' }],
    getTutorCourses: async () => [],
    getLecturerCourses: async () => [],
    getInstanceInfo: async () => ({ web_url: 'https://computor.example' }),
    getCourse: async () => ({ title: 'Grundlagen', language_code: 'de', public: true }),
    getStudentCourseContents: async () => []
  };

  let context: any;

  function provider(api: WelcomeApi | undefined = fakeApi): WelcomeWebviewProvider {
    return new WelcomeWebviewProvider(context, { api: () => api, backendUrl: async () => 'https://computor.example/api' });
  }

  function latestHtml(): string {
    return webviewPanels[webviewPanels.length - 1]!.webview.html;
  }

  beforeEach(() => {
    context = {
      subscriptions: [],
      extensionPath: extensionRoot,
      extensionUri,
      globalState: new SimpleMockMemento(),
      extension: { packageJSON: { version: '9.9.9' } }
    };
    webviewPanels.length = 0;
  });

  afterEach(() => {
    env.uiKind = UIKind.Desktop;
    env.language = 'en';
    context.subscriptions.forEach((d: any) => d?.dispose?.());
  });

  it('renders a self-contained page with the logo, its stylesheet and its script inlined', async () => {
    await provider().open();
    const html = latestHtml();

    expect(html).to.contain('Welcome to Computor, Ada!');
    expect(html).to.contain('data:image/png;base64,');
    expect(html).to.contain(fs.readFileSync(path.join(extensionRoot, 'webview-ui/welcome/welcome.css'), 'utf8').trim());
    expect(html).to.contain('CW.registerActions');
    // A linked asset would go through the service worker Firefox never routes
    // under code-server (#267) and leave the page unstyled there.
    expect(html).to.not.match(/<link rel="stylesheet"/);
    expect(html).to.not.match(/<script[^>]*\ssrc=/);
    expect(html).to.contain('Computor extension 9.9.9');
  });

  it('inlines the annotated assignment row from media/', async () => {
    await provider().open();

    const svg = fs.readFileSync(path.join(extensionRoot, 'media/welcome/assignment-row.svg'), 'utf8').trim();
    expect(latestHtml()).to.contain(`class="welcome-row-picture" role="img"`);
    expect(latestHtml()).to.contain(svg);
  });

  it('shows the desktop pointer in the browser and the browser pointer on the desktop', async () => {
    env.uiKind = UIKind.Web;
    await provider().open();
    expect(latestHtml()).to.contain('id="welcome-desktop"');

    env.uiKind = UIKind.Desktop;
    webviewPanels.length = 0;
    await provider().open();
    expect(latestHtml()).to.contain('id="welcome-browser"');
  });

  it('before sign-in, follows the display language of VS Code, and after it the account', async () => {
    env.language = 'de-AT';
    await new WelcomeWebviewProvider(context, { api: () => undefined, backendUrl: async () => undefined }).open();
    expect(latestHtml()).to.contain('Backend-URL festlegen');
    expect(webviewPanels[webviewPanels.length - 1]!.title).to.equal('Willkommen bei Computor');

    webviewPanels.length = 0;
    await provider({ ...fakeApi, getUserAccount: async () => ({ given_name: 'Ada', effective_language: 'en' }) }).open();
    expect(latestHtml()).to.contain('Welcome to Computor, Ada!');
  });

  it('opens itself once after sign-in by default', async () => {
    const page = provider();

    await page.afterSignIn();
    expect(webviewPanels).to.have.length(1);

    webviewPanels[0]!.dispose();
    await page.afterSignIn();
    expect(webviewPanels).to.have.length(1);
  });

  it('stays closed after sign-in once switched off from the page', async () => {
    const page = provider();
    await page.open();
    webviewPanels[0]!.fireMessage({ command: 'showOnStartup', data: { value: false } });
    await new Promise(resolve => setImmediate(resolve));
    webviewPanels[0]!.dispose();

    expect(isWelcomeShownOnStartup(context)).to.equal(false);
    await provider().afterSignIn();
    expect(webviewPanels).to.have.length(1);
  });

  it('refreshes an open page after sign-in, so it lists the courses', async () => {
    let api: WelcomeApi | undefined;
    const page = new WelcomeWebviewProvider(context, { api: () => api, backendUrl: async () => undefined });
    await page.open();
    expect(latestHtml()).to.contain('data-action="login"');

    api = fakeApi;
    await page.afterSignIn();
    expect(webviewPanels).to.have.length(1);
    expect(latestHtml()).to.contain('Programming in Physics');
  });

  it('speaks to a course launched into the open page, in place and in the reading language', async () => {
    let launched: string | undefined;
    let language: string | undefined;
    const page = new WelcomeWebviewProvider(context, {
      api: () => ({ ...fakeApi, getUserAccount: async () => ({ given_name: 'Ada', profile: { language_code: language } }) }),
      backendUrl: async () => undefined, launchedCourseId: () => launched
    });
    await page.open();
    expect(latestHtml()).to.contain('Welcome to Computor, Ada!');

    launched = 'c1';
    await page.refresh();
    expect(webviewPanels).to.have.length(1);
    expect(webviewPanels[0]!.title).to.equal('Welcome to Computor', 'the German course alone does not switch the page');
    expect(latestHtml()).to.contain('<strong>Your course is already open.</strong>');

    language = 'de';
    await page.refresh();
    expect(webviewPanels[0]!.title).to.equal('Willkommen bei Computor');
    expect(latestHtml()).to.contain('<strong>Dein Kurs ist schon geöffnet.</strong>');
  });

  it('opens the Welcome page next to the course landing after a course launch', async () => {
    await showMarkdownTextPreview(context, '# Willkommen', 'Grundlagen: Willkommen', { viewColumn: ViewColumn.One });
    const landing = webviewPanels[0]!;
    const page = new WelcomeWebviewProvider(context, {
      api: () => fakeApi, backendUrl: async () => undefined, launchedCourseId: () => 'c1'
    });

    await page.afterSignIn();

    expect(webviewPanels).to.have.length(2);
    expect(webviewPanels[0]).to.equal(landing);
    // Opened once per session, not again on a later sign-in.
    await page.afterSignIn();
    expect(webviewPanels).to.have.length(2);
    landing.dispose();
  });

  it('does not open a closed page on refresh', async () => {
    await provider().refresh();
    expect(webviewPanels).to.have.length(0);
  });
});

describe('welcome page contributions', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));

  it('contributes the command under the Computor category', () => {
    const command = pkg.contributes.commands.find((c: { command: string }) => c.command === 'computor.welcome');
    const key = command.title.replace(/^%|%$/g, '');
    const en = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.nls.json'), 'utf8'));
    const de = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.nls.de.json'), 'utf8'));
    expect(en[command?.category.replace(/^%|%$/g, '')]).to.equal('Computor');
    expect(en[key]).to.equal('Welcome and Help');
    expect(de[key]).to.equal('Willkommen und Hilfe');
  });

  it('puts it at the top of the student, tutor and lecturer views', () => {
    const entry = pkg.contributes.menus['view/title'].find((m: { command: string }) => m.command === 'computor.welcome');
    for (const view of ['computor.student.courses', 'computor.tutor.filters', 'computor.lecturer.courses']) {
      expect(entry?.when).to.contain(`view == ${view}`);
    }
    expect(entry?.group).to.match(/^navigation@/);
  });

  it('draws the native inline action icons on the assignment row', () => {
    const svg = fs.readFileSync(path.join(process.cwd(), 'media/welcome/assignment-row.svg'), 'utf8');
    for (const icon of ['open-preview', 'git-commit', 'beaker', 'cloud-upload', 'comment-discussion'] as CodiconName[]) {
      expect(svg).to.contain(codiconPaths[icon]);
    }
    expect(svg).to.contain(contentIconSvg('#FFFF00', 'square', 'success-submitted'));
    const html = renderWelcomeBody(model({ rowPictureSvg: svg }));
    expect(html).to.contain(codicon('beaker'));
    expect(html).to.contain(codicon('cloud-upload'));
    expect(html).to.contain('The same actions are available in the context menu.');
  });

  it('starts the walkthrough on the desktop with connecting and signing in (computor-org/issues#366)', () => {
    const [walkthrough] = pkg.contributes.walkthroughs;
    const [first] = walkthrough.steps;

    expect(first.id).to.equal('connect');
    expect(first.when).to.equal('!isWeb');
    expect(first.completionEvents).to.deep.equal(['onCommand:computor.login']);
    const en = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.nls.json'), 'utf8'));
    expect(en['walkthrough.student.connect.description']).to.contain(publicBackendUrl);
    expect(en['walkthrough.student.connect.description']).to.contain('(command:computor.changeRealmUrl)');
  });

  it('offers a walkthrough that reuses the row picture, in English and German', () => {
    const [walkthrough] = pkg.contributes.walkthroughs;
    const en = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.nls.json'), 'utf8'));
    const de = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.nls.de.json'), 'utf8'));
    const keys = JSON.stringify(walkthrough).match(/%[^%"]+%/g)!.map(key => key.slice(1, -1));

    expect(keys.length).to.be.greaterThan(0);
    for (const key of keys) {
      expect(en[key], key).to.be.a('string');
      expect(de[key], key).to.be.a('string');
    }
    expect(Object.keys(de).sort()).to.deep.equal(Object.keys(en).sort());
    for (const step of walkthrough.steps) {
      expect(fs.existsSync(path.join(process.cwd(), step.media.svg ?? step.media.image)), step.id).to.equal(true);
    }
    const commands = new Set(pkg.contributes.commands.map((c: { command: string }) => c.command));
    for (const text of Object.values(en) as string[]) {
      for (const [, command] of text.matchAll(/\(command:([\w.]+)\)/g)) {
        const view = command!.replace(/\.focus$/, '');
        const known = commands.has(command!) || pkg.contributes.views['computor-student']?.some((v: { id: string }) => v.id === view);
        expect(known, command).to.equal(true);
      }
    }
  });
});
