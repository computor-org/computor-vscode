import * as vscode from 'vscode';
import { say } from '../utils/uiLanguage';

/**
 * The course the Student view is on, in the status bar.
 *
 * A "Sync" item used to sit beside it. Its command was removed with the old
 * student features and nothing set its state any more, so it was an English
 * label that did nothing when clicked; it is gone until sync returns.
 */
export class StatusBarService implements vscode.Disposable {
    private static instance: StatusBarService;
    private courseItem: vscode.StatusBarItem;
    private shown?: { courseName?: string };

    private constructor(context: vscode.ExtensionContext) {
        void context; // Mark as intentionally unused
        this.courseItem = vscode.window.createStatusBarItem(
            vscode.StatusBarAlignment.Left,
            100
        );
        this.courseItem.name = say('Computor Course', 'Computor-Kurs');
        this.courseItem.command = 'computor.student.selectCourse';
        this.courseItem.show();
    }

    static initialize(context: vscode.ExtensionContext): StatusBarService {
        if (!StatusBarService.instance) {
            StatusBarService.instance = new StatusBarService(context);
        }
        return StatusBarService.instance;
    }

    static getInstance(): StatusBarService {
        if (!StatusBarService.instance) {
            throw new Error('StatusBarService not initialized');
        }
        return StatusBarService.instance;
    }

    updateCourse(courseName: string): void {
        this.shown = { courseName };
        this.courseItem.text = `$(book) ${courseName}`;
        // Clicking the course name is how to reach the other courses, so the
        // tooltip says so rather than leaving it to be found (computor-org/issues#623).
        this.courseItem.tooltip = say(
            `${courseName}: the course shown in the Student view. Click to switch to another course.`,
            `${courseName}: der Kurs, den die Student-Ansicht zeigt. Klicke, um zu einem anderen Kurs zu wechseln.`);
        this.courseItem.backgroundColor = undefined;
    }

    clearCourse(): void {
        this.shown = {};
        this.courseItem.text = `$(book) ${say('No course selected', 'Kein Kurs ausgewählt')}`;
        this.courseItem.tooltip = say('Click to choose a course', 'Klicken, um einen Kurs auszuwählen');
        this.courseItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    }

    /** Say the same again in the current language. */
    refreshLanguage(): void {
        this.courseItem.name = say('Computor Course', 'Computor-Kurs');
        if (!this.shown) return;
        if (this.shown.courseName !== undefined) this.updateCourse(this.shown.courseName);
        else this.clearCourse();
    }

    dispose(): void {
        this.courseItem.dispose();
    }
}
