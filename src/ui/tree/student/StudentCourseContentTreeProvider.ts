import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { promisify } from 'util';
import { ComputorApiService } from '../../../services/ComputorApiService';
import { CourseSelectionService } from '../../../services/CourseSelectionService';
import { StudentRepositoryProvisioningService } from '../../../services/StudentRepositoryProvisioningService';
import type { WebSocketService } from '../../../services/WebSocketService';
import { CourseChannelSubscription } from '../courseChannelSubscription';
import {
    formatBudgetTagged,
    submissionBudget,
    testBudget,
} from '../limitFormatting';
import { hiddenBadge, isHidden } from '../visibility';
import { SubmissionGroupStudentList, CourseContentStudentList, CourseContentTypeList, CourseContentKindList } from '../../../types/generated';
import { IconGenerator } from '../../../utils/IconGenerator';
import { assignmentBadge, ContentIconBadge, ContentIconCorner } from '../../../utils/contentIconSvg';
import { UiStateService } from '../../../services/UiStateService';
import { studentOpenFileCommand } from '../../editorLayout';
import { isCourseWelcomeContent, registerCourseWelcome } from '../../../services/WorkspaceCourseLanding';
import { hasExampleAssigned } from '../../../utils/deploymentHelpers';
import { extractGraderName } from '../../../utils/gradingHelpers';
import { buildStudentRepoRoot, studentRepoFolderFromRef } from '../../../utils/repositoryNaming';
import { extractZipBuffer } from '../../../utils/zipHelpers';
import { GitCancelledError } from '../../../exceptions/errors/GitExecError';
import { classifyRepositorySetupFailure } from '../../../utils/gitErrors';
import type { CourseMemberRepositoryGet } from '../../../types/courseGit';
import { BaseTreeDataProvider } from '../BaseTreeDataProvider';
import { hasDescription, PREVIEW_STUDENT_DESCRIPTION_COMMAND, withDescription } from '../../contentDescription';
import { notify } from '../../../utils/notify';
import { say, sayFailed, uiLanguage } from '../../../utils/uiLanguage';
import { localizedTitle } from '../../../utils/contentLanguage';
import { EMPTY_WORK_STATE, RepoWorkState, pathsTouchDirectory, readRepoWorkState } from '../../../git/repoWorkState';
import { PushHealthRegistry } from '../../../services/PushHealthRegistry';
import { AssignmentGitBadges, assignmentGitIndicator, assignmentGitTooltipLines, courseGitIndicator, courseGitTooltipLines } from '../gitIndicators';

/** Resolved course-level-git state for one course (cached per session). */
interface CourseGitModel {
    /** True when the course has a git binding (new course-level-git model). */
    configured: boolean;
    /** Effective student-repo mode: 'managed' | 'external' | 'download'. */
    mode?: string;
    /** Offered modes from the descriptor. */
    modes: string[];
    /** Local root the assignment files live under, when known. */
    repoRoot?: string;
}

interface ContentNode {
    name?: string;
    children: Map<string, ContentNode>;
    courseContent?: CourseContentStudentList;
    submissionGroup?: SubmissionGroupStudentList;
    contentType?: CourseContentTypeList;
    contentKind?: CourseContentKindList;
    isUnit: boolean;
    unreadMessageCount?: number;
}

// Interface for repository cloning items
interface CloneRepositoryItem {
    submissionGroup: SubmissionGroupStudentList;
}

/** Run from a course's "repository not ready" row; registered by StudentCommands. */
export const RETRY_COURSE_SETUP_COMMAND = 'computor.student.retryCourseRepository';

/** Row letters for the test-run and submission counters, as on the web app. */
const testRunLetter = (): string => 'T';
const submissionLetter = (): string => say('S', 'A');

/** Why Test and Submit are missing, and what the learner can do. */
function setupProblemText(): string {
    return say(
        'Computor could not set up your git repository for this course yet, so Test and Submit are not available. '
            + 'Try again in a few minutes. If it still fails, use "Report problem".',
        'Computor konnte dein Git-Repository für diesen Kurs noch nicht einrichten, deshalb fehlen Testen und Abgeben. '
            + 'Versuche es in ein paar Minuten noch einmal. Klappt es dann immer noch nicht, wähle „Problem melden“.',
    );
}

function setupProblemMessage(reason?: string): string {
    return reason ? `${setupProblemText()} (${say('Reason', 'Grund')}: ${reason})` : setupProblemText();
}

/** The reason for a failed setup in a few words, without hosts or commands. */
function setupFailureReason(error: unknown): string {
    switch (classifyRepositorySetupFailure(error)) {
        case 'authentication':
            return say('the git server refused access', 'der Git-Server hat den Zugriff abgelehnt');
        case 'unreachable':
            return say('the git server could not be reached', 'der Git-Server war nicht erreichbar');
        case 'timeout':
            return say('the download took too long', 'das Herunterladen hat zu lange gedauert');
        case 'server':
            return say('the server reported an error', 'der Server hat einen Fehler gemeldet');
        default:
            return say('an unexpected error', 'ein unerwarteter Fehler');
    }
}

/** A grading status in the learner's language ("correction_necessary" -> "Correction Necessary"). */
export function statusLabel(status: string): string {
    const german: Record<string, string> = {
        not_reviewed: 'Nicht bewertet',
        corrected: 'Bewertet',
        correction_necessary: 'Korrektur nötig',
        correction_possible: 'Verbesserung möglich',
        improvement_possible: 'Verbesserung möglich'
    };
    const english = status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    return say(english, german[status.toLowerCase()] ?? english);
}

/** Git state of one course repo, threaded into item construction (issue #332). */
interface AssignmentGitContext {
    repoRoot: string;
    state: RepoWorkState;
    pushFailing: boolean;
}


export class StudentCourseContentTreeProvider extends BaseTreeDataProvider<TreeItem> {
    private apiService: ComputorApiService;
    private courseSelection: CourseSelectionService;
    private workspaceCourseId?: string;
    private otherCourseCount = 0;
    private readonly otherCourseCountEmitter = new vscode.EventEmitter<number>();
    /** Fires when the number of courses the view leaves out changes (computor-org/issues#623). */
    readonly onDidChangeOtherCourseCount = this.otherCourseCountEmitter.event;
    private readonly instructionOnlyCourses = new Set<string>();
    private readonly workspaceExpandedNodes = new Set<string>();
    private provisioning?: StudentRepositoryProvisioningService;
    // Course-level-git model per course (descriptor + recorded repo), cached for
    // the session; cleared when a course's contents are refreshed.
    private gitModelCache: Map<string, CourseGitModel> = new Map();
    private courseContentsCache: Map<string, CourseContentStudentList[]> = new Map(); // Cache course contents per course
    private contentKinds: CourseContentKindList[] = [];
    private expandedStates: Record<string, boolean> = {};
    private readonly uiState = UiStateService.getInstanceOrUndefined();
    private itemIndex: Map<string, TreeItem> = new Map();
    private forceRefresh: boolean = false;
    // Per-render grouping cache so org/family children resolve without refetching.
    private orgGrouping: Map<string, any[]> = new Map();
    private organizationInfoCache: Map<string, { id: string; title: string; path: string }> = new Map();
    private courseFamilyInfoCache: Map<string, { id: string; title: string; path: string }> = new Map();
    private courseInfoCache: Map<string, { orgId: string | null; familyId: string | null }> = new Map();
    // Track courses that have been set up in this session (to avoid redundant bulk setup on course expand)
    private coursesSetupThisSession: Set<string> = new Set();
    private readonly courseRepositoryPreparations = new Map<string, Promise<void>>();
    // The setup running for a course. A course has one repository, so the
    // course, its assignments, a launch and a retry all share one attempt.
    private readonly courseSetupsInFlight = new Map<string, Promise<string | undefined>>();
    // Track individual assignments where setup has already been attempted (to avoid repeated popups)
    private assignmentsSetupAttempted: Set<string> = new Set();
    // Courses whose repository setup failed this session, with the reason when
    // one is known. The course shows a row saying so, because a notification
    // alone is easily missed and Test and Submit stay hidden until the
    // repository exists. Only that row's retry starts the setup again.
    private readonly setupProblems = new Map<string, string | undefined>();
    private wsSubscription = new CourseChannelSubscription('student-tree');
    // Git work state per course repo root (● / ↑ badges); promise-cached so
    // concurrent renders share one git invocation, cleared by the watcher.
    private repoWorkStateCache: Map<string, Promise<RepoWorkState>> = new Map();
    private gitBadgeRefreshTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        apiService: ComputorApiService,
        courseSelection: CourseSelectionService,
        context?: vscode.ExtensionContext
    ) {
        super();
        this.apiService = apiService;
        this.courseSelection = courseSelection;
        if (context) {
            // Course-level-git provisioning (managed/external/download) for courses
            // on the new model; needs the extension context for secret storage.
            this.provisioning = new StudentRepositoryProvisioningService(context, apiService);
            this.loadExpandedStates();
            this.setupStudentDirWatcher(context);
        }
    }

    /**
     * Anything changing under `student/` — edits made outside VS Code, commits
     * and pushes (both touch `.git`) — re-reads git state so the ● / ↑ badges
     * track reality (issue #332). Re-render only: API caches stay warm, so a
     * burst of file events costs local git + fs work, not requests.
     */
    private setupStudentDirWatcher(context: vscode.ExtensionContext): void {
        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!wsRoot) {
            return;
        }
        const watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(path.join(wsRoot, 'student')), '**/*')
        );
        const schedule = () => this.scheduleGitBadgeRefresh();
        watcher.onDidCreate(schedule);
        watcher.onDidChange(schedule);
        watcher.onDidDelete(schedule);
        context.subscriptions.push(watcher);
    }

    /**
     * The assignment a path on disk belongs to, from what the tree has already
     * loaded (computor-org/issues#352).
     *
     * The reverse of what the badges do: they take an assignment and ask which
     * dirty paths touch it, this takes a path and asks whose it is. Answers only
     * for courses already rendered — a delete inside a course the student has
     * not opened this session is nothing this tree knows about, and provoking a
     * fetch from a file-system event is not worth it.
     */
    findAssignmentForPath(fsPath: string): {
        repoRoot: string;
        courseId: string;
        title: string;
        submissionGroupId?: string;
    } | undefined {
        for (const [courseId, model] of this.gitModelCache) {
            const repoRoot = model.repoRoot;
            if (!repoRoot || !model.configured) {
                continue;
            }
            const relative = path.relative(repoRoot, fsPath);
            if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
                continue;
            }

            for (const content of this.courseContentsCache.get(courseId) ?? []) {
                const dir = (content as any)?.directory as string | undefined;
                if (!dir || !path.isAbsolute(dir)) {
                    continue;
                }
                const withinAssignment = path.relative(dir, fsPath);
                if (withinAssignment.startsWith('..') || path.isAbsolute(withinAssignment)) {
                    continue;
                }
                return {
                    repoRoot,
                    courseId,
                    title: content.title || content.path || 'assignment',
                    submissionGroupId: (content as any)?.submission_group?.id
                };
            }
        }
        return undefined;
    }

    private scheduleGitBadgeRefresh(): void {
        if (this.gitBadgeRefreshTimer) {
            clearTimeout(this.gitBadgeRefreshTimer);
        }
        this.gitBadgeRefreshTimer = setTimeout(() => {
            this.gitBadgeRefreshTimer = undefined;
            this.repoWorkStateCache.clear();
            this.onDidChangeTreeDataEmitter.fire(undefined);
        }, 300);
    }

    private getRepoWorkState(repoRoot: string): Promise<RepoWorkState> {
        let cached = this.repoWorkStateCache.get(repoRoot);
        if (!cached) {
            cached = fs.existsSync(path.join(repoRoot, '.git'))
                ? readRepoWorkState(repoRoot)
                : Promise.resolve(EMPTY_WORK_STATE);
            this.repoWorkStateCache.set(repoRoot, cached);
        }
        return cached;
    }

    /** Git context for a course's items, or undefined when it has no local repo. */
    private async resolveGitContext(courseId: string): Promise<AssignmentGitContext | undefined> {
        const model = this.gitModelCache.get(courseId);
        if (!model?.configured || !model.repoRoot || model.mode === 'download') {
            console.log(`[StudentTree] git badges skipped for course ${courseId}: ` +
                (!model ? 'git model not resolved yet' : !model.configured ? 'course not on course-level git' :
                 model.mode === 'download' ? 'download mode (no git)' : 'no local repo root'));
            return undefined;
        }
        const state = await this.getRepoWorkState(model.repoRoot);
        console.log(`[StudentTree] git badges for course ${courseId}: ${state.dirtyPaths.length} dirty, ` +
            `${state.unpushedPaths.length} unpushed file(s), ${state.aheadCount} ahead (${model.repoRoot})`);
        return { repoRoot: model.repoRoot, state, pushFailing: PushHealthRegistry.isFailing(model.repoRoot) };
    }

    /** ● / ↑ / ⚠ badges for one leaf node, or undefined when clean. */
    private assignmentBadges(child: ContentNode, ctx?: AssignmentGitContext): AssignmentGitBadges | undefined {
        // Same singular/plural recovery as buildContentTree — a leaf without a
        // resolvable type can never be an assignment.
        const contentType = child.contentType
            || (child.courseContent as any)?.course_content_type
            || (child.courseContent as any)?.course_content_types;
        if (!ctx || contentType?.course_content_kind_id !== 'assignment') {
            return undefined;
        }
        const dir = (child.courseContent as any)?.directory as string | undefined;
        if (!dir || !path.isAbsolute(dir)) {
            return undefined;
        }
        const relDir = path.relative(ctx.repoRoot, dir);
        if (relDir.startsWith('..')) {
            return undefined;
        }
        // relDir '' = the assignment IS the repo root (legacy one-repo-per-
        // assignment layout) — then the whole repo's state is its state.
        const dirty = relDir ? pathsTouchDirectory(relDir, ctx.state.dirtyPaths) : ctx.state.dirtyPaths.length > 0;
        const unpushed = relDir ? pathsTouchDirectory(relDir, ctx.state.unpushedPaths) : ctx.state.unpushedPaths.length > 0;
        if (!dirty && !unpushed) {
            return undefined;
        }
        return { dirty, unpushed, pushFailing: ctx.pushFailing };
    }

    /**
     * OR-combined badges of every assignment in the subtree, so units — and
     * nested units — carry the glyph of whatever they contain (issue #332).
     */
    private subtreeBadges(node: ContentNode, ctx?: AssignmentGitContext): AssignmentGitBadges | undefined {
        if (!ctx) {
            return undefined;
        }
        let dirty = false;
        let unpushed = false;
        const stack: ContentNode[] = [node];
        while (stack.length > 0 && !(dirty && unpushed)) {
            const current = stack.pop()!;
            for (const child of current.children.values()) {
                stack.push(child);
            }
            if (current.isUnit || current === node) {
                continue;
            }
            const badges = this.assignmentBadges(current, ctx);
            if (badges) {
                dirty = dirty || badges.dirty;
                unpushed = unpushed || badges.unpushed;
            }
        }
        if (!dirty && !unpushed) {
            return undefined;
        }
        return { dirty, unpushed, pushFailing: ctx.pushFailing };
    }
    
    setWebSocketService(wsService: WebSocketService): void {
        this.wsSubscription.setService(wsService);
    }

    private subscribeToCourseChannels(courseIds: string[]): void {
        this.wsSubscription.subscribeCourses(courseIds, {
            onDeploymentStatusChanged: (event) => {
                console.log(`[StudentTree/WS] Deployment status changed: ${event.course_content_id} -> ${event.new_status}`);
                if (event.new_status === 'deployed' || event.new_status === 'failed') {
                    this.refreshContentById(event.course_id, event.course_content_id);
                }
            },
            onDeploymentAssigned: (event) => {
                console.log(`[StudentTree/WS] Deployment assigned: ${event.course_content_id}`);
                this.refreshContentById(event.course_id, event.course_content_id);
            },
            onDeploymentUnassigned: (event) => {
                console.log(`[StudentTree/WS] Deployment unassigned: ${event.course_content_id}`);
                this.refreshContentById(event.course_id, event.course_content_id);
            },
            onCourseContentUpdated: (event) => {
                console.log(`[StudentTree/WS] Course content updated: ${event.course_content_id} (${event.change_type})`);
                // For structural changes, refresh the whole course
                this.refreshCourseById(event.course_id);
            },
            onCourseUpdated: (event) => {
                // A course-level change (issue #338: `visible`) can empty or
                // repopulate the entire tree, so nothing narrower than a full
                // course refresh is correct here.
                console.log(`[StudentTree/WS] Course updated: ${event.course_id} (${event.change_type})`);
                this.refreshCourseById(event.course_id);
            },
            // Unread badges (computor-org/issues#317). Submission messages
            // reach this client over its user:<id> channel, which every
            // connection is subscribed to — the course channel never carries
            // them. Handlers see all events, so filter here.
            onMessageNew: (_channel, data) => {
                const message = ((data as any)?.data ?? data) as {
                    submission_group_id?: string; course_id?: string; course_content_id?: string;
                };
                if (!message?.submission_group_id) {
                    return;
                }
                this.scheduleUnreadRefresh(message.course_id, message.course_content_id);
            },
            // Reading the thread elsewhere must drop the badge too.
            onReadUpdate: () => this.scheduleUnreadRefresh(undefined, undefined),
            // Test result, submission or grading (issue #554), on the user:<id>
            // inbox; the course channel never carries it.
            onSubmissionGroupUpdated: (event) => {
                this.scheduleStatusRefresh(event.course_id, event.course_content_id);
            },
        });
    }

    private unreadRefreshTimer: ReturnType<typeof setTimeout> | undefined;

    /** Debounced badge refresh — a burst of messages is one refetch. */
    private scheduleUnreadRefresh(courseId?: string, courseContentId?: string): void {
        if (this.unreadRefreshTimer) {
            clearTimeout(this.unreadRefreshTimer);
        }
        this.unreadRefreshTimer = setTimeout(() => {
            this.unreadRefreshTimer = undefined;
            this.apiService.clearStudentCourseContentsCache(courseId);
            if (courseId && courseContentId) {
                this.refreshContentById(courseId, courseContentId);
            } else if (courseId) {
                this.refreshCourseById(courseId);
            } else {
                this.courseContentsCache.clear();
                this.onDidChangeTreeDataEmitter.fire(undefined);
            }
        }, 300);
    }

    private statusRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

    /** Debounced per content: one test run or a doubled channel delivery is one refetch. */
    private scheduleStatusRefresh(courseId: string, courseContentId: string): void {
        const pending = this.statusRefreshTimers.get(courseContentId);
        if (pending) {
            clearTimeout(pending);
        }
        this.statusRefreshTimers.set(courseContentId, setTimeout(() => {
            this.statusRefreshTimers.delete(courseContentId);
            this.refreshContentById(courseId, courseContentId);
        }, 300));
    }

    private refreshContentById(courseId: string, courseContentId: string): void {
        if (this.itemIndex.has(courseContentId)) {
            void this.refreshContentItem(courseContentId, courseId);
        } else {
            this.refreshCourseById(courseId);
        }
    }

    private refreshCourseById(courseId: string): void {
        this.courseContentsCache.delete(courseId);
        this.gitModelCache.delete(courseId);
        const courseItem = this.itemIndex.get(`course-${courseId}`);
        if (courseItem) {
            this.onDidChangeTreeDataEmitter.fire(courseItem);
        } else {
            this.onDidChangeTreeDataEmitter.fire(undefined);
        }
    }

    private async loadExpandedStates(): Promise<void> {
        try {
            // Synchronous read; see UiStateService. The await this replaced was
            // a race the first render could win (computor-org/issues#285).
            this.expandedStates = { ...(this.uiState?.expandedNodes('student') ?? {}) };
            // Mark courses that were expanded at startup as already set up
            // for bulk course-level setup (avoids duplicate bulk clone on course expand).
            // Individual assignment-level setup is tracked separately and always allowed.
            for (const nodeId of Object.keys(this.expandedStates)) {
                if (nodeId.startsWith('course-') && this.expandedStates[nodeId]) {
                    this.coursesSetupThisSession.add(nodeId.replace('course-', ''));
                }
            }
            console.log('Loaded student tree expanded states:', Object.keys(this.expandedStates));
            console.log('Courses with bulk setup skipped:', Array.from(this.coursesSetupThisSession));
        } catch (error) {
            console.error('Failed to load student tree expanded states:', error);
            this.expandedStates = {};
        }
    }
    
    override refresh(): void {
        this.forceRefresh = true;
        this.courseContentsCache.clear();
        this.gitModelCache.clear();
        this.repoWorkStateCache.clear();
        this.contentKinds = [];
        this.itemIndex.clear();
        this.orgGrouping.clear();
        this.courseInfoCache.clear();
        // Org/family name caches are kept — they rarely change and avoid redundant lookups.
        // Clear assignment setup tracking so failed assignments can retry on refresh
        this.assignmentsSetupAttempted.clear();
        // Don't clear expanded states on refresh - preserve them
        super.refresh();
    }

    /** A web launch opens its course directly; assignment expansion still sets up code lazily. */
    setWorkspaceCourse(courseId: string): void {
        this.workspaceCourseId = courseId;
        this.instructionOnlyCourses.add(courseId);
        this.workspaceExpandedNodes.clear();
        this.refresh();
    }

    /**
     * How many of the learner's courses the view leaves out while it shows a
     * single course (a launched workspace, or one chosen with Switch Course);
     * 0 while every course is listed.
     */
    getOtherCourseCount(): number {
        return this.otherCourseCount;
    }

    private setOtherCourseCount(count: number): void {
        if (count === this.otherCourseCount) return;
        this.otherCourseCount = count;
        this.otherCourseCountEmitter.fire(count);
    }

    refreshNode(element?: TreeItem): void {
        this.onDidChangeTreeDataEmitter.fire(element);
    }
    
    /**
     * Refetch one content's state and update its row, its units and the
     * course root in place. Firing the existing item alone is not enough:
     * VS Code re-reads the same object, whose icon was computed from the old
     * data (issue #554).
     */
    async refreshContentItem(contentId: string, courseId?: string): Promise<void> {
        try {
            const existing = this.itemIndex.get(contentId);
            const course = courseId
                ?? (existing instanceof CourseContentItem ? await this.findCourseIdForContent(existing.courseContent) : undefined)
                ?? this.courseSelection.getCurrentCourseId();
            if (!course) {
                this.onDidChangeTreeDataEmitter.fire(undefined);
                return;
            }

            // The full list keeps the enriched fields (type, colour) that the
            // single-content endpoint omits.
            this.apiService.clearStudentCourseContentsCache(course);
            this.apiService.clearStudentCourseContentCache(contentId);
            const list = await this.apiService.getStudentCourseContents(course, { force: true }) || [];
            this.courseContentsCache.set(course, list);
            await this.annotateCourseGit(course, list);

            const updated = list.find(c => c.id === contentId);
            const item = this.itemIndex.get(contentId);
            if (!updated || !(item instanceof CourseContentItem)) {
                this.refreshCourseById(course);
                return;
            }
            item.applyUpdate(updated);
            this.onDidChangeTreeDataEmitter.fire(item);

            const gitContext = await this.resolveGitContext(course);
            const tree = this.buildContentTree(list, [], [], this.contentKinds, course);
            const segments = (updated.path || '').split('.');
            for (let depth = segments.length - 1; depth > 0; depth--) {
                const unitPath = segments.slice(0, depth).join('.');
                const unit = list.find(c => c.path === unitPath);
                const unitItem = unit?.id ? this.itemIndex.get(unit.id) : undefined;
                const freshNode = this.findNodeByPath(tree, unitPath);
                if (unitItem instanceof CourseContentPathItem && freshNode) {
                    unitItem.updateFromNode(freshNode, this.subtreeBadges(freshNode, gitContext));
                    this.onDidChangeTreeDataEmitter.fire(unitItem);
                }
            }

            const rootItem = this.itemIndex.get(`course-${course}`);
            if (rootItem instanceof CourseRootItem) {
                rootItem.updateCounts(list.length);
                this.onDidChangeTreeDataEmitter.fire(rootItem);
            }
        } catch (e) {
            console.error('refreshContentItem failed:', e);
            this.onDidChangeTreeDataEmitter.fire(undefined);
        }
    }
    
    /**
     * Handle node expansion/collapse state changes
     */
    async onTreeItemExpanded(element: TreeItem): Promise<void> {
        if (element.id) {
            await this.setNodeExpanded(element.id, true);
        }
    }
    
    async onTreeItemCollapsed(element: TreeItem): Promise<void> {
        if (element.id) {
            await this.setNodeExpanded(element.id, false);
        }
    }
    
    getTreeItem(element: TreeItem): vscode.TreeItem {
        return element;
    }
    
    async getChildren(element?: TreeItem): Promise<TreeItem[]> {
        // Handle filesystem children for assignment items
        if (element instanceof CourseContentItem) {
            const contentType = element.contentType;
            const isAssignment = contentType?.course_content_kind_id === 'assignment';
            if (!isAssignment) {
                return [];
            }
            // Assignment files come from the course-level-git model (managed /
            // external / download); there is no legacy submission_group.repository
            // path anymore.
            const directory = (element.courseContent as any).directory as string | undefined;
            const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const courseId = await this.findCourseIdForContent(element.courseContent);
            if (!courseId) {
                return [new MessageItem(say('Could not determine the course for this assignment.', 'Der Kurs dieser Aufgabe konnte nicht ermittelt werden.'), 'warning')];
            }
            const model = await this.resolveCourseGit(wsRoot, courseId);
            if (!model.configured) {
                return [new MessageItem(say('This course has no git repository configured.', 'Für diesen Kurs ist kein Git-Repository eingerichtet.'), 'info')];
            }
            return this.getAssignmentChildrenNewModel(element, wsRoot, courseId, directory, model);
        }

        // Handle filesystem children for FileSystemItem
        if (element instanceof FileSystemItem && element.type === vscode.FileType.Directory) {
            try {
                const readdir = promisify(fs.readdir);
                const stat = promisify(fs.stat);
                const files = await readdir(element.uri.fsPath);
                const items: TreeItem[] = [];
                
                for (const file of files) {
                    const filePath = path.join(element.uri.fsPath, file);
                    const stats = await stat(filePath);
                    const isDirectory = stats.isDirectory();
                    
                    const fileItem = new FileSystemItem(
                        file,
                        vscode.Uri.file(filePath),
                        isDirectory ? vscode.FileType.Directory : vscode.FileType.File,
                        element.repoRoot,
                        element
                    );
                    items.push(fileItem);
                }
                
                // Sort: directories first, then files, alphabetically
                items.sort((a, b) => {
                    const aIsDir = (a as FileSystemItem).type === vscode.FileType.Directory;
                    const bIsDir = (b as FileSystemItem).type === vscode.FileType.Directory;
                    if (aIsDir && !bIsDir) return -1;
                    if (!aIsDir && bIsDir) return 1;
                    return a.label!.toString().localeCompare(b.label!.toString());
                });
                
                return items;
            } catch (error) {
                console.error('Error reading directory:', error);
                return [];
            }
        }
        
        if (!element) {
            // Root level - group courses by organization
            try {
                const shouldForce = this.forceRefresh;
                const courses = await this.apiService.getStudentCourses({ force: shouldForce });
                if (!courses || courses.length === 0) {
                    console.log('[StudentTree] No courses available');
                    this.setOtherCourseCount(0);
                    return [new MessageItem(say('No courses available.', 'Keine Kurse verfügbar.'), 'warning')];
                }

                if (this.workspaceCourseId) {
                    const course = courses.find(candidate => candidate.id === this.workspaceCourseId);
                    this.setOtherCourseCount(courses.filter(candidate => candidate.id !== this.workspaceCourseId).length);
                    if (!course) return [new MessageItem(say('This course is no longer available.', 'Dieser Kurs ist nicht mehr verfügbar.'), 'warning')];
                    this.subscribeToCourseChannels([course.id]);
                    const item = await this.buildCourseRootItem(course, shouldForce);
                    this.forceRefresh = false;
                    return [item];
                }

                // Ensure content kinds cached
                if (this.contentKinds.length === 0) {
                    this.contentKinds = await this.apiService.getCourseContentKinds() || [];
                }

                // Every course is listed, so nothing is left out.
                this.setOtherCourseCount(0);

                // Contents are fetched only for the course the learner opens.
                this.orgGrouping.clear();
                this.courseInfoCache.clear();
                for (const course of courses) {
                    const orgId = (course.organization_id ?? '__no_org__') as string;
                    const familyId = (course.course_family_id ?? null) as string | null;
                    this.courseInfoCache.set(course.id, { orgId: course.organization_id ?? null, familyId });
                    if (!this.orgGrouping.has(orgId)) this.orgGrouping.set(orgId, []);
                    this.orgGrouping.get(orgId)!.push(course);

                }

                // Resolve organization names for all real org ids in parallel.
                const realOrgIds = [...this.orgGrouping.keys()].filter(id => id !== '__no_org__');
                await Promise.all(realOrgIds.map(id => this.resolveOrganization(id)));

                const items: TreeItem[] = [];

                for (const orgId of realOrgIds) {
                    const orgInfo = this.organizationInfoCache.get(orgId)!;
                    const courseCount = this.orgGrouping.get(orgId)!.length;
                    const nodeId = `org-${orgId}`;
                    const expanded = this.getExpandedState(nodeId);
                    const item = new OrganizationItem(orgInfo, courseCount, expanded);
                    item.id = nodeId;
                    this.itemIndex.set(nodeId, item);
                    items.push(item);
                }

                // Courses without an organization id render at root as a fallback.
                const orphanCourses = this.orgGrouping.get('__no_org__') || [];
                for (const course of orphanCourses) {
                    items.push(await this.buildCourseRootItem(course, shouldForce));
                }

                if (this.forceRefresh) {
                    this.forceRefresh = false;
                }

                this.subscribeToCourseChannels(courses.map((c: any) => c.id));

                return items;
            } catch (error: any) {
                console.error('Failed to load course root:', error);
                const message = error?.response?.data?.message || error?.message || 'Unknown error';
                return [new MessageItem(sayFailed('Error loading course', 'Der Kurs konnte nicht geladen werden', message), 'error')];
            }
        }

        // Organization expanded -> show its course families
        if (element instanceof OrganizationItem) {
            const courses = this.orgGrouping.get(element.organizationInfo.id) || [];
            const familyGroups = new Map<string, any[]>();
            for (const c of courses) {
                const fid = (c.course_family_id ?? '__no_family__') as string;
                if (!familyGroups.has(fid)) familyGroups.set(fid, []);
                familyGroups.get(fid)!.push(c);
            }

            const realFamilyIds = [...familyGroups.keys()].filter(id => id !== '__no_family__');
            await Promise.all(realFamilyIds.map(id => this.resolveCourseFamily(id)));

            const items: TreeItem[] = [];
            for (const familyId of realFamilyIds) {
                const familyInfo = this.courseFamilyInfoCache.get(familyId)!;
                const fcourses = familyGroups.get(familyId)!;
                const nodeId = `family-${familyId}`;
                const expanded = this.getExpandedState(nodeId);
                const item = new CourseFamilyItem(
                    familyInfo,
                    element.organizationInfo.id,
                    element.organizationInfo,
                    fcourses.length,
                    expanded
                );
                item.id = nodeId;
                this.itemIndex.set(nodeId, item);
                items.push(item);
            }

            // Courses with no course family fall through directly under the org.
            const orphanCourses = familyGroups.get('__no_family__') || [];
            for (const course of orphanCourses) {
                items.push(await this.buildCourseRootItem(course, false));
            }

            return items;
        }

        // Course family expanded -> show its courses
        if (element instanceof CourseFamilyItem) {
            const courses = (this.orgGrouping.get(element.organizationId) || [])
                .filter(c => (c.course_family_id ?? null) === element.courseFamilyInfo.id);
            const items: TreeItem[] = [];
            for (const course of courses) {
                items.push(await this.buildCourseRootItem(course, false));
            }
            return items;
        }


        // Handle course root node
        if (element instanceof CourseRootItem) {
            const selectedCourseId = element.courseId;
            try {
                // First expansion: for a MANAGED course, pre-clone the single
                // course repository (course-level-git model) so all its
                // assignments are ready. external/download are deferred to
                // per-assignment expansion (they may prompt / download).
                if (this.provisioning && !this.instructionOnlyCourses.has(selectedCourseId)
                    && !this.coursesSetupThisSession.has(selectedCourseId)) {
                    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                    const model = await this.resolveCourseGit(wsRoot, selectedCourseId);
                    if (model.configured && model.mode === 'managed') {
                        await this.setupCourseGitWithProgress(selectedCourseId, model, String(element.title ?? 'course'));
                    }
                    this.coursesSetupThisSession.add(selectedCourseId);
                }

                // Ensure kinds and contents
                if (this.contentKinds.length === 0) this.contentKinds = await this.apiService.getCourseContentKinds() || [];
                const shouldForce = this.forceRefresh;
                let courseContents = this.courseContentsCache.get(selectedCourseId);
                if (!courseContents || shouldForce) {
                    courseContents = await this.apiService.getStudentCourseContents(selectedCourseId, { force: shouldForce }) || [];
                    this.courseContentsCache.set(selectedCourseId, courseContents);
                }
                if (shouldForce) {
                    this.forceRefresh = false;
                }

                // Resolve course-level-git paths/mode onto the contents so files,
                // README and the commit/test/submit actions resolve correctly.
                await this.annotateCourseGit(selectedCourseId, courseContents);

                // Build and present under course root
                const tree = this.buildContentTree(courseContents, [], [], this.contentKinds, selectedCourseId);
                // Optionally update root item description
                const prevDescription = element.description;
                element.updateCounts(courseContents.length);
                const gitContext = await this.resolveGitContext(selectedCourseId);
                element.setGitStatus(gitContext ? {
                    dirty: gitContext.state.dirtyPaths.length > 0,
                    aheadCount: gitContext.state.aheadCount,
                    pushFailing: gitContext.pushFailing
                } : undefined);
                // The row itself was already rendered before this children query;
                // a changed badge needs its own item refresh to become visible.
                // Guarded on an actual change so it cannot loop.
                if (element.description !== prevDescription) {
                    this.onDidChangeTreeDataEmitter.fire(element);
                }
                const items = this.createTreeItems(tree, gitContext);
                return this.setupProblems.has(selectedCourseId)
                    ? [this.setupProblemItem(selectedCourseId), ...items]
                    : items;
            } catch (e) {
                console.error('Failed to load children for course root:', e);
                return [];
            }
        }

        // Handle content items (units/folders)
        if (element instanceof CourseContentPathItem) {
            try {
                // Units know their course through their own content — the course
                // *selection* may be unset or point at a different course, which
                // silently dropped the git badges of nested assignments.
                const nodeContent = element.node.courseContent;
                const selectedCourseId = (nodeContent ? await this.findCourseIdForContent(nodeContent) : undefined)
                    ?? this.courseSelection.getCurrentCourseId();
                if (!selectedCourseId) return this.createTreeItems(element.node);
                let courseContents = this.courseContentsCache.get(selectedCourseId);
                const shouldForce = this.forceRefresh;
                if (!courseContents || shouldForce) {
                    courseContents = await this.apiService.getStudentCourseContents(selectedCourseId, { force: shouldForce }) || [];
                    this.courseContentsCache.set(selectedCourseId, courseContents);
                }
                if (shouldForce) {
                    this.forceRefresh = false;
                }
                await this.annotateCourseGit(selectedCourseId, courseContents);
                const gitContext = await this.resolveGitContext(selectedCourseId);
                const tree = this.buildContentTree(courseContents, [], [], this.contentKinds, selectedCourseId);
                const targetPath = element.node.courseContent?.path;
                if (!targetPath) return this.createTreeItems(element.node, gitContext);
                const refreshedNode = this.findNodeByPath(tree, targetPath);
                if (refreshedNode) {
                    element.updateFromNode(refreshedNode, this.subtreeBadges(refreshedNode, gitContext));
                    return this.createTreeItems(refreshedNode, gitContext);
                }
                return this.createTreeItems(element.node, gitContext);
            } catch (e) {
                console.error('Failed to refresh unit children:', e);
                return this.createTreeItems(element.node);
            }
        }
        
        return [];
    }

    // Find a node in the built tree by its content path
    private findNodeByPath(root: ContentNode, pathStr: string): ContentNode | undefined {
        if (!pathStr) return undefined;
        // Depth-first traversal to match the courseContent.path
        const stack: ContentNode[] = [root];
        while (stack.length > 0) {
            const node = stack.pop()!;
            if (node.courseContent?.path === pathStr) return node;
            for (const child of node.children.values()) stack.push(child);
        }
        return undefined;
    }
    
    /**
     * Find the course ID for a given content item
     */
    private async findCourseIdForContent(content: CourseContentStudentList): Promise<string | undefined> {
        // Check if content has course_id directly
        if ((content as any).course_id) {
            return (content as any).course_id;
        }
        
        // Search through cached course contents
        for (const [courseId, contents] of this.courseContentsCache.entries()) {
            if (contents.some(c => c.id === content.id)) {
                return courseId;
            }
        }
        
        // If not found in cache, we might need to refresh courses
        // This shouldn't happen in normal flow but handle it gracefully
        return undefined;
    }
    
    private buildContentTree(
        courseContents: CourseContentStudentList[], // Student endpoint returns enriched content
        submissionGroups: SubmissionGroupStudentList[], // Unused but kept for API compatibility
        contentTypes: CourseContentTypeList[], // Unused but kept for API compatibility  
        contentKinds: CourseContentKindList[],
        courseId?: string
    ): ContentNode {
        registerCourseWelcome(courseContents, courseId);
        void submissionGroups; // Suppress unused parameter warning
        void contentTypes; // Suppress unused parameter warning
        const root: ContentNode = { children: new Map(), isUnit: false };
        
        // Create a map of content kinds by ID for quick lookup
        const contentKindMap = new Map<string, CourseContentKindList>();
        for (const ck of contentKinds) {
            contentKindMap.set(ck.id, ck);
        }
        
        // Build tree from course content hierarchically
        // First, sort content by path to ensure parent items come before children
        const sortedContent = [...courseContents].sort((a, b) => {
            // Compare path depth first (shorter paths = higher in tree)
            const aDepth = (a.path.match(/\./g) || []).length;
            const bDepth = (b.path.match(/\./g) || []).length;
            if (aDepth !== bDepth) {
                return aDepth - bDepth;
            }
            // Then by position
            return a.position - b.position;
        });
        
        // Create a map to track all content items by their path for parent-child lookup
        const contentMap = new Map<string, ContentNode>();
        
        for (const content of sortedContent) {
            // Student endpoint has everything embedded
            // Handle both course_content_type (singular) and course_content_types (plural)
            const contentType = content.course_content_type || (content as any).course_content_types;
            const contentKind = contentType ? contentKindMap.get(contentType.course_content_kind_id) : undefined;
            const submissionGroup = content.submission_group || undefined;
            
            // Determine if this content is a unit (has descendants)
            const isUnit = contentKind ? contentKind.has_descendants : false;
            // The backend writes the SAME submission-group unread number into
            // both the content and the submission group, so summing them
            // showed every unread message twice (computor-org/issues#317).
            const totalUnread = submissionGroup?.unread_message_count
                ?? content.unread_message_count ?? 0;
            
            const node: ContentNode = {
                name: content.title || content.path.split('.').pop() || content.path,
                children: new Map(),
                courseContent: content,
                submissionGroup,
                contentType,
                contentKind,
                isUnit,
                unreadMessageCount: totalUnread
            };
            
            contentMap.set(content.path, node);
            
            // Find parent path and attach to parent or root
            const pathParts = content.path.split('.');
            if (pathParts.length === 1) {
                // Top-level item, add directly to root
                root.children.set(content.path, node);
            } else {
                // Find parent by removing the last part of the path
                const parentPath = pathParts.slice(0, -1).join('.');
                const parentNode = contentMap.get(parentPath);
                if (parentNode) {
                    parentNode.children.set(content.path, node);
                } else {
                    // Parent doesn't exist yet, add to root for now
                    // This shouldn't happen with proper sorting, but it's a fallback
                    root.children.set(content.path, node);
                }
            }
        }
        
        this.aggregateUnreadCounts(root);
        return root;
    }

    private aggregateUnreadCounts(node: ContentNode): number {
        // Same value on both fields — take one, never the sum (see above).
        const ownUnread = node.submissionGroup?.unread_message_count
            ?? node.courseContent?.unread_message_count ?? 0;
        let total = ownUnread;

        node.children.forEach((child) => {
            total += this.aggregateUnreadCounts(child);
        });

        node.unreadMessageCount = total;
        return total;
    }
    
    private createTreeItems(node: ContentNode, gitContext?: AssignmentGitContext): TreeItem[] {
        const items: TreeItem[] = [];
        
        // Sort children by position if available, then alphabetically
        const sortedChildren = Array.from(node.children.entries()).sort((a, b) => {
            const contentA = a[1].courseContent;
            const contentB = b[1].courseContent;
            
            // If both have course content, sort by position
            if (contentA && contentB) {
                return contentA.position - contentB.position;
            }
            
            // Otherwise sort alphabetically
            return a[0].localeCompare(b[0]);
        });
        
        sortedChildren.forEach(([name, child]) => {
            if (child.isUnit) {
                // Unit node - containers for other content items
                const nodeId = child.courseContent ? child.courseContent.id : `unit-${name}`;
                const unitItem = new CourseContentPathItem(
                    child.name || name,
                    child,
                    this.getExpandedState(nodeId),
                    this.subtreeBadges(child, gitContext)
                );
                if (unitItem.id) this.itemIndex.set(unitItem.id, unitItem);
                items.push(unitItem);
            } else if (child.courseContent) {
                // Leaf node - actual course content (assignment, reading, etc.)
                const contentItem = new CourseContentItem(
                    child.courseContent,
                    child.submissionGroup,
                    child.contentType,
                    this.courseSelection,
                    this.getExpandedState(child.courseContent.id),
                    this.assignmentBadges(child, gitContext)
                );
                if (contentItem.id) this.itemIndex.set(contentItem.id, contentItem);
                items.push(contentItem);
            }
        });
        
        return items;
    }

    /**
     * Resolve a course's course-level-git model: whether it has a binding, the
     * effective student-repo mode, and (when known) the local root the
     * assignment files live under. Cached per session.
     */
    private async resolveCourseGit(wsRoot: string | undefined, courseId: string): Promise<CourseGitModel> {
        const cached = this.gitModelCache.get(courseId);
        if (cached) {
            return cached;
        }
        let model: CourseGitModel = { configured: false, modes: [] };
        try {
            const descriptor = await this.apiService.getCourseGitDescriptor(courseId);
            if (descriptor?.configured) {
                const modes = descriptor.student_repo_modes || [];
                let repo: CourseMemberRepositoryGet | null = null;
                try {
                    repo = await this.apiService.getCourseRepository(courseId);
                } catch {
                    repo = null;
                }
                // The student's recorded repo mode wins; otherwise default to the
                // first usable offered mode (managed > external > download).
                const mode = repo?.mode
                    || (modes.includes('managed') ? 'managed'
                        : modes.includes('external') ? 'external'
                        : modes.includes('download') ? 'download'
                        : undefined);
                let repoRoot: string | undefined;
                if (wsRoot) {
                    if ((mode === 'managed' || mode === 'external') && repo?.repo_ref) {
                        repoRoot = buildStudentRepoRoot(
                            wsRoot,
                            studentRepoFolderFromRef(repo.repo_ref, repo.course_member_id || repo.id),
                        );
                    } else if (mode === 'download') {
                        // Deterministic, tree-owned extract location (the interactive
                        // "Download template" command uses a user-chosen folder).
                        repoRoot = buildStudentRepoRoot(wsRoot, `download.${courseId}`);
                    }
                }
                model = { configured: true, mode, modes, repoRoot };
            }
        } catch (e) {
            // Unconfigured / API error → fall back to the legacy submission-group flow
            // for THIS render, but do not remember it. Caching a failed fetch
            // permanently demoted the course to the legacy flow for the rest of
            // the session — wrong repo roots and wrong actions — until the whole
            // extension was reloaded, even though the next call would have
            // succeeded.
            console.warn('[StudentTree] resolveCourseGit failed, using legacy flow for this render:', e);
            return model;
        }
        this.gitModelCache.set(courseId, model);
        return model;
    }

    /**
     * Stamp each course content with its resolved course-level-git info so the
     * tree items (and the README / commit / test / submit handlers) work:
     *  - `directory` is rewritten to the ABSOLUTE local path ({repoRoot}/{dir}),
     *    which everything downstream relies on (the legacy model did this via
     *    StudentRepositoryManager.updateExistingRepositoryPaths);
     *  - `__studentRepoMode` carries the mode (managed/external/download) so the
     *    item can expose the right actions.
     * Idempotent: skips contents whose directory is already absolute.
     */
    private async annotateCourseGit(courseId: string, contents: CourseContentStudentList[]): Promise<void> {
        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const model = await this.resolveCourseGit(wsRoot, courseId);
        if (!model.configured) {
            return;
        }
        for (const c of contents) {
            (c as any).__studentRepoMode = model.mode;
            const dir = (c as any).directory as string | undefined;
            if (model.repoRoot && dir && !path.isAbsolute(dir)) {
                (c as any).directory = path.join(model.repoRoot, dir);
            }
        }
    }

    /** Assignment children for a course on the new course-level-git model. */
    private async getAssignmentChildrenNewModel(
        element: CourseContentItem,
        wsRoot: string | undefined,
        courseId: string,
        directory: string | undefined,
        model: CourseGitModel,
    ): Promise<TreeItem[]> {
        if (!wsRoot) {
            return [new MessageItem(say('Open a workspace folder to set up your repository.', 'Öffne einen Arbeitsbereichsordner, um dein Repository einzurichten.'), 'warning')];
        }
        if (!model.mode) {
            return [new MessageItem(say(`This course offers no usable git mode (${model.modes.join(', ') || 'none'}).`, `Dieser Kurs bietet keine nutzbare Git-Variante an (${model.modes.join(', ') || 'keine'}).`), 'warning')];
        }

        let repoRoot = model.repoRoot;
        const setupKey = `${courseId}:${element.courseContent.id}`;
        // `directory` may already be absolute — annotateCourseGit rewrites it to
        // {repoRoot}/{dir}. Joining an absolute path onto repoRoot again would yield
        // a doubled, non-existent path and wrongly re-trigger provisioning (e.g. on
        // the tree refresh that follows a test run). Resolve it the same way the
        // file-listing below (absDir) does.
        const absAssignmentDir = directory
            ? (path.isAbsolute(directory) ? directory : (repoRoot ? path.join(repoRoot, directory) : undefined))
            : undefined;
        const dirMissing = !repoRoot || !absAssignmentDir || !fs.existsSync(absAssignmentDir);
        if (dirMissing && this.setupProblems.has(courseId)) {
            // The course's one repository already failed to set up. Expanding
            // an assignment must not start another full clone (issues#433), and
            // the refresh after a failure re-renders an expanded assignment, so
            // it would repeat on its own. Retrying is this row's action.
            return [this.setupProblemItem(courseId, element.courseContent.id)];
        }
        if (dirMissing && !this.assignmentsSetupAttempted.has(setupKey)) {
            this.assignmentsSetupAttempted.add(setupKey);
            const setupRoot = await this.setupCourseGitWithProgress(courseId, model, element.courseContent.title || 'assignment');
            if (setupRoot) {
                repoRoot = setupRoot;
            } else {
                // Setup may have recorded the repo (repo_ref) without us having a
                // path yet — recompute from the refreshed model.
                const refreshed = await this.resolveCourseGit(wsRoot, courseId);
                repoRoot = refreshed.repoRoot ?? repoRoot;
            }
        }

        if (!repoRoot) {
            return [this.gitModeGuidance(model, courseId)];
        }
        if (!directory) {
            return [new MessageItem(say('Assignment not available yet', 'Aufgabe noch nicht verfügbar'), 'info')];
        }
        const absDir = path.isAbsolute(directory) ? directory : path.join(repoRoot, directory);
        if (!fs.existsSync(absDir)) {
            return [new MessageItem(say('Assignment not available yet', 'Aufgabe noch nicht verfügbar'), 'info')];
        }
        return this.listAssignmentFiles(absDir, repoRoot, element);
    }

    /**
     * Set up the repository of the course a workspace was launched for, in the
     * background once its instructions are open, so that Test and Submit are on
     * its assignment rows from the start instead of after the first expansion
     * (integration round 1, N17). Only managed courses: external and download
     * may ask the learner something and stay with the expansion.
     */
    async prepareCourseRepository(courseId: string): Promise<void> {
        const pending = this.courseRepositoryPreparations.get(courseId);
        if (pending) return pending;
        const preparation = (async () => {
            if (!this.provisioning || this.coursesSetupThisSession.has(courseId)) return;
            const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const model = await this.resolveCourseGit(wsRoot, courseId);
            if (!model.configured || model.mode !== 'managed') return;
            this.coursesSetupThisSession.add(courseId);
            await this.setupCourseGitWithProgress(courseId, model, undefined, vscode.ProgressLocation.Window);
            this.refresh();
        })();
        this.courseRepositoryPreparations.set(courseId, preparation);
        try {
            await preparation;
        } finally {
            if (this.courseRepositoryPreparations.get(courseId) === preparation) {
                this.courseRepositoryPreparations.delete(courseId);
            }
        }
    }

    /** Try the course's repository setup again, from its problem row. */
    async retryCourseRepository(courseId: string): Promise<void> {
        this.coursesSetupThisSession.delete(courseId);
        this.gitModelCache.delete(courseId);
        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const model = await this.resolveCourseGit(wsRoot, courseId);
        if (!model.configured) return;
        this.coursesSetupThisSession.add(courseId);
        await this.setupCourseGitWithProgress(courseId, model);
        this.refresh();
    }

    /** Provision/clone (managed, external) or download+extract (download) for a
     * course on the new model, with a cancellable progress notification (or, for
     * the background setup of a launch, a status bar progress). Returns the local
     * repo root on success, else undefined; a failure leaves a row in the tree.
     * A call while the course's setup is running waits for that one. */
    private setupCourseGitWithProgress(
        courseId: string,
        model: CourseGitModel,
        title?: string,
        location: vscode.ProgressLocation = vscode.ProgressLocation.Notification,
    ): Promise<string | undefined> {
        const running = this.courseSetupsInFlight.get(courseId);
        if (running) return running;
        const setup = this.runCourseGitSetup(courseId, model, title, location)
            .finally(() => this.courseSetupsInFlight.delete(courseId));
        this.courseSetupsInFlight.set(courseId, setup);
        return setup;
    }

    private async runCourseGitSetup(
        courseId: string,
        model: CourseGitModel,
        title: string | undefined,
        location: vscode.ProgressLocation,
    ): Promise<string | undefined> {
        return vscode.window.withProgress({
            location,
            title: title
                ? say(`Setting up repository for ${title}…`, `Repository für ${title} wird eingerichtet …`)
                : say('Setting up your repository…', 'Dein Repository wird eingerichtet …'),
            cancellable: location === vscode.ProgressLocation.Notification,
        }, async (progress, token) => {
            try {
                if (model.mode === 'managed' || model.mode === 'external') {
                    if (!this.provisioning) { return undefined; }
                    const outcome = await this.provisioning.setUpRepository(courseId, {
                        cancellationToken: token,
                        onProgress: (m) => progress.report({ message: m }),
                    });
                    // The repo_ref (and thus the path) may now exist — drop the cache
                    // so the next resolveCourseGit recomputes repoRoot.
                    this.gitModelCache.delete(courseId);
                    if (outcome.status === 'cloned' || outcome.status === 'already-cloned') {
                        this.clearSetupProblem(courseId);
                        return outcome.path;
                    }
                    if (outcome.status === 'forgejo-login-required') {
                        // The git server has no account or token for the learner yet.
                        // Its address is often internal to the deployment, so it is
                        // only offered when it is a public https address.
                        const web = outcome.repo.web_url || outcome.repo.server_url || '';
                        this.reportSetupProblem(courseId, undefined, web.startsWith('https://') ? web : undefined);
                    } else if (outcome.status === 'unsupported-mode') {
                        void notify.info(say(
                            `This course offers: ${outcome.modes.join(', ') || 'no git modes'}.`,
                            `Dieser Kurs bietet: ${outcome.modes.join(', ') || 'keine Git-Variante'}.`,
                        ));
                    }
                    return undefined;
                }
                if (model.mode === 'download' && model.repoRoot) {
                    progress.report({ message: say('Downloading course template…', 'Kursvorlage wird heruntergeladen …') });
                    const buffer = await this.apiService.downloadTemplateArchive(courseId);
                    await fs.promises.mkdir(model.repoRoot, { recursive: true });
                    progress.report({ message: say('Extracting…', 'Wird entpackt …') });
                    // Never overwrite the learner's files: a retry only restores what is missing.
                    await extractZipBuffer(buffer, model.repoRoot, { overwrite: false });
                    this.clearSetupProblem(courseId);
                    return model.repoRoot;
                }
            } catch (e) {
                if (e instanceof GitCancelledError) {
                    void notify.info(say('Setup cancelled. Expand the assignment again to retry.',
                        'Einrichtung abgebrochen. Klappe die Aufgabe noch einmal auf, um es erneut zu versuchen.'));
                    return undefined;
                }
                // The full (credential-redacted) error is for the log; the
                // learner gets its class, without internal hosts or commands.
                console.error('[StudentTree] new-model setup failed:', e);
                this.reportSetupProblem(courseId, setupFailureReason(e));
            }
            return undefined;
        });
    }

    private clearSetupProblem(courseId: string): void {
        if (this.setupProblems.delete(courseId)) this.refresh();
    }

    /**
     * Say in the learner's language that the repository is missing and what to
     * do about it: a row at the top of the course, and one notification with
     * the same actions.
     */
    private reportSetupProblem(courseId: string, reason?: string, gitServerUrl?: string): void {
        this.setupProblems.set(courseId, reason);
        this.refresh();
        const retry = say('Try again', 'Erneut versuchen');
        const report = say('Report problem', 'Problem melden');
        const open = say('Open git server', 'Git-Server öffnen');
        const message = setupProblemMessage(reason);
        void notify.warning(message, retry, report, ...(gitServerUrl ? [open] : [])).then(choice => {
            if (choice === retry) void this.retryCourseRepository(courseId);
            else if (choice === report) void vscode.commands.executeCommand('computor.reportProblem');
            else if (choice === open && gitServerUrl) void vscode.env.openExternal(vscode.Uri.parse(gitServerUrl));
        });
    }

    /** The course's retry row; under an assignment it needs its own tree id. */
    private setupProblemItem(courseId: string, assignmentId?: string): MessageItem {
        const item = new MessageItem(
            say('Repository missing', 'Repository fehlt'),
            'warning',
            { command: RETRY_COURSE_SETUP_COMMAND, title: say('Try again', 'Erneut versuchen'), arguments: [courseId] },
        );
        // Short label for a narrow sidebar; the action follows dimmed, the
        // reason is in the tooltip and in what a screen reader announces.
        item.description = say('click to try again', 'zum erneuten Versuch klicken');
        item.id = assignmentId ? `setup-problem-${courseId}-${assignmentId}` : `setup-problem-${courseId}`;
        item.tooltip = setupProblemMessage(this.setupProblems.get(courseId));
        item.accessibilityInformation = { label: `${item.label}, ${item.description}. ${item.tooltip}` };
        return item;
    }

    /** A clickable hint when we can't auto-resolve the repo for a mode. */
    private gitModeGuidance(model: CourseGitModel, courseId: string): MessageItem {
        if (model.mode === 'external') {
            return new MessageItem(
                'Set up your repository — click to configure',
                'warning',
                { command: 'computor.student.setupCourseRepository', title: 'Set up repository', arguments: [courseId] },
            );
        }
        if (model.mode === 'download') {
            return new MessageItem(
                'Download the course template — click to download',
                'info',
                { command: 'computor.student.downloadTemplate', title: 'Download template', arguments: [courseId] },
            );
        }
        return new MessageItem(say('Repository not ready yet. Expand the assignment again to retry.',
            'Repository noch nicht bereit. Klappe die Aufgabe noch einmal auf, um es erneut zu versuchen.'), 'info');
    }

    /** List the files of a cloned/extracted assignment directory (shared by the
     * legacy and new-model paths). */
    private async listAssignmentFiles(absDir: string, repoRoot?: string, parent?: TreeItem): Promise<TreeItem[]> {
        try {
            const readdir = promisify(fs.readdir);
            const stat = promisify(fs.stat);
            const files = await readdir(absDir);
            const items: TreeItem[] = [];
            for (const file of files) {
                if (file === 'mediaFiles' || file === 'README.md' || (file.startsWith('README_') && file.endsWith('.md'))) {
                    continue;
                }
                const filePath = path.join(absDir, file);
                const stats = await stat(filePath);
                const isDirectory = stats.isDirectory();
                items.push(new FileSystemItem(
                    file,
                    vscode.Uri.file(filePath),
                    isDirectory ? vscode.FileType.Directory : vscode.FileType.File,
                    repoRoot,
                    parent,
                ));
            }
            if (items.length === 0) {
                return [new MessageItem(say('Empty assignment - no files available', 'Leere Aufgabe – keine Dateien vorhanden'), 'info')];
            }
            items.sort((a, b) => {
                const aIsDir = (a as FileSystemItem).type === vscode.FileType.Directory;
                const bIsDir = (b as FileSystemItem).type === vscode.FileType.Directory;
                if (aIsDir && !bIsDir) return -1;
                if (!aIsDir && bIsDir) return 1;
                return a.label!.toString().localeCompare(b.label!.toString());
            });
            return items;
        } catch (error) {
            console.error('Error reading assignment directory:', error);
            return [new MessageItem(say('Error reading repository files', 'Die Dateien des Repositorys konnten nicht gelesen werden'), 'error')];
        }
    }

    getExpandedCourseIds(): Set<string> {
        const ids = new Set<string>();
        for (const nodeId of Object.keys(this.expandedStates)) {
            if (nodeId.startsWith('course-') && this.expandedStates[nodeId]) {
                ids.add(nodeId.replace('course-', ''));
            }
        }
        return ids;
    }

    private getExpandedState(nodeId: string): boolean {
        // Restoring an expanded assignment can trigger repository setup before
        // its instructions appear. A new launch starts collapsed below course.
        if (this.workspaceCourseId) return this.workspaceExpandedNodes.has(nodeId);
        // Check if we have a saved state for this node
        if (nodeId in this.expandedStates) {
            return this.expandedStates[nodeId] || false;
        }
        // Default to collapsed for better performance
        return false;
    }

    private async resolveOrganization(orgId: string): Promise<{ id: string; title: string; path: string }> {
        const cached = this.organizationInfoCache.get(orgId);
        if (cached) return cached;
        try {
            const org = await this.apiService.getOrganization(orgId);
            if (org) {
                const info = { id: org.id, title: org.title || org.path, path: org.path };
                this.organizationInfoCache.set(orgId, info);
                return info;
            }
        } catch (err) {
            console.warn(`[StudentTree] Failed to resolve organization ${orgId}:`, err);
        }
        const fallback = { id: orgId, title: 'Organization', path: orgId };
        this.organizationInfoCache.set(orgId, fallback);
        return fallback;
    }

    private async resolveCourseFamily(familyId: string): Promise<{ id: string; title: string; path: string }> {
        const cached = this.courseFamilyInfoCache.get(familyId);
        if (cached) return cached;
        try {
            const family = await this.apiService.getCourseFamily(familyId);
            if (family) {
                const info = { id: family.id, title: family.title || family.path, path: family.path };
                this.courseFamilyInfoCache.set(familyId, info);
                return info;
            }
        } catch (err) {
            console.warn(`[StudentTree] Failed to resolve course family ${familyId}:`, err);
        }
        const fallback = { id: familyId, title: 'Course Family', path: familyId };
        this.courseFamilyInfoCache.set(familyId, fallback);
        return fallback;
    }

    /**
     * Git mode + clone state for a course row's context value. Falls back to
     * "unknown, not cloned" on any failure so the repair actions stay reachable
     * rather than a hiccup silently emptying the menu.
     */
    private async resolveCourseGitBinding(courseId: string): Promise<CourseGitBinding> {
        try {
            const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const model = await this.resolveCourseGit(wsRoot, courseId);
            if (!model.configured) {
                return { cloned: false };
            }
            return {
                mode: model.mode,
                cloned: !!model.repoRoot && fs.existsSync(model.repoRoot)
            };
        } catch (error) {
            console.warn(`[StudentTree] Could not resolve the git binding for course ${courseId}:`, error);
            return { cloned: false };
        }
    }

    private async buildCourseRootItem(course: any, shouldForce: boolean): Promise<CourseRootItem> {
        const courseId = course.id;
        const title = (course.title || course.name || course.path || `Course ${courseId}`) as string;

        let courseContents = this.courseContentsCache.get(courseId);
        if (!courseContents || shouldForce) {
            courseContents = await this.apiService.getStudentCourseContents(courseId, { force: shouldForce }) || [];
            this.courseContentsCache.set(courseId, courseContents);
        }

        const itemCount = courseContents.length;
        const rootId = `course-${courseId}`;
        const orgInfo = course.organization_id ? this.organizationInfoCache.get(course.organization_id) : undefined;
        const familyInfo = course.course_family_id ? this.courseFamilyInfoCache.get(course.course_family_id) : undefined;
        const courseItem = new CourseRootItem(
            title,
            courseId,
            itemCount,
            this.getExpandedState(rootId),
            orgInfo,
            familyInfo,
            (course as any).description,
            await this.resolveCourseGitBinding(courseId)
        );
        courseItem.id = rootId;
        this.itemIndex.set(rootId, courseItem);
        // Repo badge from the git model the context value above just resolved
        // and cached, so the row carries its ●/↑/⚠ from the first render rather
        // than only after the course has been expanded once.
        const gitContext = await this.resolveGitContext(courseId);
        if (gitContext) {
            courseItem.setGitStatus({
                dirty: gitContext.state.dirtyPaths.length > 0,
                aheadCount: gitContext.state.aheadCount,
                pushFailing: gitContext.pushFailing
            });
        }
        return courseItem;
    }
    
    async setNodeExpanded(nodeId: string, expanded: boolean): Promise<void> {
        console.log(`Setting student node ${nodeId} expanded state to: ${expanded}`);
        
        if (expanded) {
            this.workspaceExpandedNodes.add(nodeId);
            this.expandedStates[nodeId] = true;
        } else {
            this.workspaceExpandedNodes.delete(nodeId);
            delete this.expandedStates[nodeId];
        }
        
        this.uiState?.setExpanded('student', nodeId, expanded);
    }
}

/** What the course row needs to know about its repository to gate its menu. */
interface CourseGitBinding {
    mode?: string;
    cloned: boolean;
}

abstract class TreeItem extends vscode.TreeItem {
    constructor(
        label: string,
        collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(label, collapsibleState);
    }
}

class CourseRootItem extends TreeItem {
    private readonly tooltipParts: string[];

    constructor(
        public readonly title: string,
        public readonly courseId: string,
        itemCount: number,
        expanded: boolean = true,
        public readonly organizationInfo?: { title: string; path: string },
        public readonly courseFamilyInfo?: { title: string; path: string },
        courseDescription?: string | null,
        gitBinding?: CourseGitBinding
    ) {
        super(title, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        this.iconPath = new vscode.ThemeIcon('book');
        // Course rows carry their git binding so the menu can hide the actions
        // that do not apply — "Set up Repository" once a clone exists, or
        // "Download Template" outside download mode (computor-org/issues#353).
        // Built here rather than in a setter because `withDescription` below
        // appends `.hasDescription`, and that suffix has to stay last.
        this.contextValue = [
            'studentCourseRoot',
            gitBinding?.mode === 'managed' ? 'gitManaged'
                : gitBinding?.mode === 'external' ? 'gitExternal'
                : gitBinding?.mode === 'download' ? 'gitDownload'
                : 'gitUnknown',
            gitBinding?.cloned ? 'cloned' : 'notCloned'
        ].join('.');
        this.updateCounts(itemCount);
        this.tooltipParts = [`${say('Course', 'Kurs')}: ${this.title}`];
        if (this.courseFamilyInfo) {
            this.tooltipParts.push(`${say('Course Family', 'Kursfamilie')}: ${this.courseFamilyInfo.title}`);
        }
        if (this.organizationInfo) {
            this.tooltipParts.push(`${say('Organization', 'Organisation')}: ${this.organizationInfo.title}`);
        }
        // Read by a screen reader instead of the tooltip.
        this.accessibilityInformation = { label: `${this.title}, ${say('course', 'Kurs')}` };
        // Facts only — the description stays behind the book icon; hovering a
        // course must not unroll paragraphs of markdown (#353).
        this.tooltip = this.tooltipParts.join('\n');
        withDescription(this, title, courseDescription);
    }

    updateCounts(itemCount: number): void {
        // Intentionally no item count in the root title/description
        this.description = undefined;
    }

    /** Repo-level git state (issue #332): glyphs in the description, terse lines in the tooltip. */
    setGitStatus(git?: { dirty: boolean; aheadCount: number; pushFailing: boolean }): void {
        this.description = git ? courseGitIndicator(git.dirty, git.aheadCount, git.pushFailing) : undefined;
        const gitLines = git ? courseGitTooltipLines(git.dirty, git.aheadCount, git.pushFailing) : [];
        this.tooltip = [...this.tooltipParts, ...gitLines].join('\n');
    }
}

class OrganizationItem extends TreeItem {
    constructor(
        public readonly organizationInfo: { id: string; title: string; path: string },
        public readonly courseCount: number,
        expanded: boolean
    ) {
        super(organizationInfo.title, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        this.iconPath = new vscode.ThemeIcon('organization');
        this.contextValue = 'studentOrganization';
        this.tooltip = `${say('Organization', 'Organisation')}: ${organizationInfo.title}`;
        this.description = courseCount > 1 ? say(`${courseCount} courses`, `${courseCount} Kurse`) : undefined;
    }
}

class CourseFamilyItem extends TreeItem {
    constructor(
        public readonly courseFamilyInfo: { id: string; title: string; path: string },
        public readonly organizationId: string,
        public readonly organizationInfo: { id: string; title: string; path: string },
        public readonly courseCount: number,
        expanded: boolean
    ) {
        super(courseFamilyInfo.title, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        this.iconPath = new vscode.ThemeIcon('folder-library');
        this.contextValue = 'studentCourseFamily';
        this.tooltip = `${say('Course Family', 'Kursfamilie')}: ${courseFamilyInfo.title}\n${say('Organization', 'Organisation')}: ${organizationInfo.title}`;
        this.description = courseCount > 1 ? say(`${courseCount} courses`, `${courseCount} Kurse`) : undefined;
    }
}

class MessageItem extends TreeItem {
    constructor(message: string, severity: 'info' | 'warning' | 'error', command?: vscode.Command) {
        super(message, vscode.TreeItemCollapsibleState.None);

        switch (severity) {
            case 'warning':
                this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('editorWarning.foreground'));
                break;
            case 'error':
                this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('editorError.foreground'));
                break;
            default:
                this.iconPath = new vscode.ThemeIcon('info');
        }
        if (command) {
            this.command = command;
        }
    }
}

class CourseContentPathItem extends TreeItem {
    constructor(
        public readonly name: string,
        public node: ContentNode,
        expanded: boolean = false,
        private gitBadges?: AssignmentGitBadges
    ) {
        super(name, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        
        this.applyIcon(node);
        
        this.contextValue = 'studentCourseUnit';
        this.id = node.courseContent ? node.courseContent.id : `unit-${name}`;

        this.applyCounts(node);
        withDescription(this, name, node.courseContent?.description);
        if (node.courseContent && hasDescription(node.courseContent.description) && isCourseWelcomeContent(node.courseContent)) {
            // The authored Welcome remains a reading destination when clicked.
            // Other units only expand, leaving the current instructions open.
            this.command = { command: PREVIEW_STUDENT_DESCRIPTION_COMMAND, title: 'Show Description', arguments: [this] };
        }
        // 'hidden' marks the row for staff; it comes LAST so the prefix- and
        // suffix-anchored menu clauses keep matching — leading the value cost a
        // hidden row its whole context menu (#353).
        if (isHidden(node.courseContent as any)) {
            this.contextValue = `${this.contextValue}.hidden`;
        }
    }

    public updateFromNode(node: ContentNode, gitBadges?: AssignmentGitBadges): void {
        this.node = node;
        this.gitBadges = gitBadges;
        this.applyIcon(node);
        this.applyCounts(node);
    }

    private applyIcon(node: ContentNode): void {
        try {
            // Units (folders) always use circle shape; include grading-status corner dot when available.
            const derivedContentType = node.contentType
                || (node.courseContent as any)?.course_content_type
                || (node.courseContent as any)?.course_content_types;
            const color = derivedContentType?.color || (node.courseContent as any)?.color || 'grey';

            const status = ((node.courseContent as any)?.status || node.submissionGroup?.status)?.toLowerCase?.();
            const corner: 'corrected' | 'correction_necessary' | 'correction_possible' | 'none' =
                status === 'corrected' ? 'corrected'
                    : status === 'correction_necessary' ? 'correction_necessary'
                        : (status === 'correction_possible' || status === 'improvement_possible') ? 'correction_possible'
                            : 'none';

            this.iconPath = corner === 'none'
                ? IconGenerator.getColoredIcon(color, 'circle')
                : IconGenerator.getColoredIconWithBadge(color, 'circle', 'none', corner);
        } catch {
            // Fallback to default folder icon
            this.iconPath = new vscode.ThemeIcon('folder-opened');
        }
    }

    private countItems(node: ContentNode): number {
        let count = 0;
        Array.from(node.children.values()).forEach(child => {
            if (child.courseContent && !child.isUnit) {
                count++;
            } else if (child.isUnit || child.children.size > 0) {
                count += this.countItems(child);
            }
        });
        return count;
    }

    private applyCounts(node: ContentNode): void {
        const count = this.countItems(node);
        const unread = node.unreadMessageCount ?? 0;
        // Units carry the marker too, not just the assignments under them: the
        // unit is usually the row the lecturer actually hid, so leaving it
        // unmarked showed the consequence everywhere except the cause.
        // (No "N items" here — nothing anyone acts on; the count lives in the
        // tooltip.)
        const invisible = hiddenBadge(node.courseContent as any);
        const parts = [
            ...(invisible ? [invisible] : []),
            ...(unread > 0 ? [`🔔 ${unread}`] : []),
        ];
        // Git state of the assignments underneath (issue #332) — outside the
        // bullet list so the glyphs read as one prefix, like on assignments.
        const gitIndicator = this.gitBadges ? assignmentGitIndicator(this.gitBadges) : '';
        const description = [gitIndicator, parts.join(' • ')].filter(Boolean).join(' ');
        this.description = description || undefined;

        const unreadText = say(`${unread} unread message${unread === 1 ? '' : 's'}`,
            `${unread} ungelesene Nachricht${unread === 1 ? '' : 'en'}`);
        const tooltipLines = [
            `${say('Unit', 'Einheit')}: ${this.name}`,
            say(`${count} item${count !== 1 ? 's' : ''}`, `${count} ${count !== 1 ? 'Einträge' : 'Eintrag'}`)
        ];
        // ?localize= resolves only the content's own title, not its embedded type's.
        const typeTitle = localizedTitle(node.contentType, uiLanguage());
        if (typeTitle) {
            tooltipLines.push(`${say('Type', 'Typ')}: ${typeTitle}`);
        }
        const status = (node.courseContent as any)?.status || node.submissionGroup?.status;
        if (status) {
            tooltipLines.push(`Status: ${statusLabel(status)}`);
        }
        if (unread > 0) {
            tooltipLines.push(unreadText);
        }
        // Read by a screen reader instead of the tooltip: name first.
        this.accessibilityInformation = {
            label: [node.courseContent?.title || this.name, typeTitle || say('unit', 'Einheit'), ...(unread > 0 ? [unreadText] : [])].join(', ')
        };
        if (this.gitBadges) {
            tooltipLines.push(...assignmentGitTooltipLines(this.gitBadges));
        }
        // Facts only; the full description stays behind the book icon (#353).
        this.tooltip = tooltipLines.join('\n');
    }

}

class CourseContentItem extends TreeItem implements Partial<CloneRepositoryItem> {
    constructor(
        public readonly courseContent: CourseContentStudentList,
        public readonly submissionGroup: SubmissionGroupStudentList | undefined,
        public readonly contentType: CourseContentTypeList | undefined,
        courseSelection: CourseSelectionService,
        expanded: boolean = false,
        private readonly gitBadges?: AssignmentGitBadges
    ) {
        void courseSelection; // Not used but required for type consistency
        const label = courseContent.title || courseContent.path;
        
        // Make assignments with repositories always expandable
        const isAssignment = contentType?.course_content_kind_id === 'assignment';
        const directory = (courseContent as any).directory;
        const workspaceFolders = vscode.workspace.workspaceFolders || [];
        const resolvedDirectory = typeof directory === 'string'
            ? (path.isAbsolute(directory)
                ? directory
                : (workspaceFolders[0] ? path.join(workspaceFolders[0].uri.fsPath, directory) : undefined))
            : undefined;
        const hasClonedRepo = Boolean(resolvedDirectory && fs.existsSync(resolvedDirectory));
        void hasClonedRepo; // Suppress unused variable warning

        // Always make assignments expandable so we can attempt to surface their files,
        // even if repository metadata is missing or the directory is not yet available.
        const shouldBeExpandable = isAssignment;
        const collapsibleState = shouldBeExpandable 
            ? (expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed)
            : vscode.TreeItemCollapsibleState.None;
        super(label, collapsibleState);
        
        this.id = courseContent.id;
        this.setupIcon();
        this.setupDescription();
        this.setupTooltip();
        this.setupContextValue();
        this.setupCommand();
    }

    private setupCommand(): void {
        this.command = this.isAssignment()
            ? { command: PREVIEW_STUDENT_DESCRIPTION_COMMAND, title: 'Show Description', arguments: [this] }
            : undefined;
    }

    // Update this item's data from a fresh course content object
    public applyUpdate(updatedContent: CourseContentStudentList): void {
        // Handle both course_content_type (singular) and course_content_types (plural)
        const newContentType = (updatedContent as any).course_content_type || (updatedContent as any).course_content_types;

        console.log('[CourseContentItem.applyUpdate] Applying update:', {
            contentId: updatedContent.id,
            hasCourseContentType: !!(updatedContent as any).course_content_type,
            hasCourseContentTypes: !!(updatedContent as any).course_content_types,
            newContentTypeColor: newContentType?.color,
            newContentTypeKind: newContentType?.course_content_kind_id,
            oldContentType: this.contentType ? { color: this.contentType.color, kind: this.contentType.course_content_kind_id } : null
        });

        // Preserve the old absolute directory path before overwriting
        const oldDirectory = (this.courseContent as any)?.directory;

        // Overwrite backing fields (readonly at type-level only)
        (this as any).courseContent = updatedContent;
        (this as any).submissionGroup = updatedContent.submission_group;
        if (newContentType) {
            (this as any).contentType = newContentType;
        }

        // If we had an absolute path and the new data has a relative path or no path,
        // restore the old absolute path to prevent commands from disappearing
        if (oldDirectory && path.isAbsolute(oldDirectory)) {
            const newDirectory = (updatedContent as any)?.directory;
            if (!newDirectory || !path.isAbsolute(newDirectory)) {
                (updatedContent as any).directory = oldDirectory;
            }
        }

        // Recompute visual aspects
        this.setupIcon();
        this.setupDescription();
        this.setupTooltip();
        this.setupContextValue();
        this.setupCommand();
    }
    
    private setupIcon(): void {
        // Use the color from contentType, or grey as default
        // Handle both course_content_type (singular) and course_content_types (plural)
        const derivedContentType = this.contentType
            || (this.courseContent as any)?.course_content_type
            || (this.courseContent as any)?.course_content_types;
        const color = derivedContentType?.color || (this.courseContent as any)?.color || 'grey';

        console.log('[CourseContentItem.setupIcon] Setting up icon:', {
            contentId: this.courseContent?.id,
            derivedContentType: derivedContentType ? { color: derivedContentType.color, kind: derivedContentType.course_content_kind_id } : null,
            color,
            hasContentType: !!this.contentType,
            hasCourseContentType: !!(this.courseContent as any)?.course_content_type,
            hasCourseContentTypes: !!(this.courseContent as any)?.course_content_types
        });

        try {
            // Determine shape based on course_content_kind_id
            // 'assignment' gets square, 'unit' (or anything else) gets circle
            const shape = derivedContentType?.course_content_kind_id === 'assignment' ? 'square' : 'circle';

            // Determine success/failure badge for assignments with grading info
            let badge: ContentIconBadge = 'none';
            let corner: ContentIconCorner = 'none';

            // Get status: prefer courseContent.status (works for both assignments and units),
            // fallback to submissionGroup.status for backward compatibility
            const status = ((this.courseContent as any)?.status || this.submissionGroup?.status)?.toLowerCase();
            if (status === 'corrected') corner = 'corrected';
            else if (status === 'correction_necessary') corner = 'correction_necessary';
            else if (status === 'correction_possible' || status === 'improvement_possible') corner = 'correction_possible';

            if (shape === 'square') {
                badge = assignmentBadge(this.courseContent);
            }

            this.iconPath = (badge === 'none' && corner === 'none')
                ? IconGenerator.getColoredIcon(color, shape)
                : IconGenerator.getColoredIconWithBadge(color, shape, badge, corner);
        } catch (error) {
            // Fallback to default theme icons if icon generation fails
            console.error('[CourseContentItem] Icon generation failed:', error, {
                color,
                contentType: this.contentType,
                courseContentType: (this.courseContent as any)?.course_content_type
            });
            if (hasExampleAssigned(this.courseContent)) {
                this.iconPath = new vscode.ThemeIcon('file-code');
            } else {
                this.iconPath = new vscode.ThemeIcon('file');
            }
        }
    }
    
    private isAssignment(): boolean {
        // Handle both course_content_type (singular) and course_content_types (plural)
        const effectiveContentType = this.contentType
            || (this.courseContent as any)?.course_content_type
            || (this.courseContent as any)?.course_content_types;
        if (!effectiveContentType) return hasExampleAssigned(this.courseContent);

        // First check the explicit kind_id
        if (effectiveContentType.course_content_kind_id === 'assignment') {
            return true;
        }

        // Fall back to checking slug for assignment-related keywords
        const assignmentTypes = ['assignment', 'exercise', 'homework', 'task', 'lab', 'quiz', 'exam'];
        const slug = effectiveContentType.slug?.toLowerCase() || '';
        return assignmentTypes.some(type => slug.includes(type));
    }
    
    private setupDescription(): void {
        // New compact metrics in brackets: Tests, Submissions, Points
        const entries: string[] = [];

        // Git state first (issue #332): ● uncommitted, ↑ unpushed, ⚠ push failing.
        if (this.gitBadges) {
            const indicator = assignmentGitIndicator(this.gitBadges);
            if (indicator) {
                entries.push(`${indicator} `);
            }
        }

        // A hidden row reaching a student tree means the viewer is staff: the
        // backend drops these for students. Marked first so it reads before
        // the counters (issue #338).
        const hidden = hiddenBadge(this.courseContent as any);
        if (hidden) {
            entries.push(`${hidden} `);
        }

        const unreadCount = this.submissionGroup?.unread_message_count
            ?? this.courseContent?.unread_message_count ?? 0;
        if (unreadCount > 0) {
            entries.push(`🔔 ${unreadCount}`);
        }

        // Test runs, then submissions, tagged as the web app's assignment list
        // writes them: "1T / 1S" in English, "1T / 1A" in German, or "0/2T"
        // with a limit, so a capped assignment shows its budget before the
        // first run instead of appearing unlimited until it refuses one. The
        // bare positional "(1)(0)" left a learner guessing which was which.
        // An untouched, unlimited assignment stays empty until something has
        // happened. The tooltip spells out both letters.
        const tests = testBudget(this.courseContent as any, this.submissionGroup as any);
        const submissions = submissionBudget(this.courseContent as any, this.submissionGroup as any);
        const testsKnown = tests.max !== null || typeof (this.courseContent as any)?.result_count === 'number';
        const submissionsKnown = submissions.max !== null || typeof this.submissionGroup?.count === 'number';
        const anything = [tests, submissions].some(budget => budget.max !== null || budget.used > 0);
        const counters: string[] = [];
        if (anything && testsKnown) {
            counters.push(formatBudgetTagged(tests, testRunLetter()));
        }
        if (anything && submissionsKnown) {
            counters.push(formatBudgetTagged(submissions, submissionLetter()));
        }
        if (counters.length > 0) {
            const separated = entries.length > 0 && !entries[entries.length - 1]!.endsWith(' ');
            entries.push(`${separated ? ' ' : ''}${counters.join(' / ')}`);
        }

        // Built as a list rather than appended to, because `description` was
        // being set to undefined and then `+=`-ed onto — which rendered the
        // literal text "undefined 100%" whenever there were no counters.
        //
        // Two positional slots: the test result first, the grading second. A
        // grade without a test run keeps its place by rendering the test slot
        // as "-%", so the second percentage always *is* the grade — a lone
        // number was being read as a test result whichever of the two it
        // happened to be (issue #354). Nothing is shown when neither exists.
        const testResult = (this.courseContent?.result?.result) as number | undefined;
        const rawGrade = this.submissionGroup?.grading as number | undefined;
        const hasTestResult = typeof testResult === 'number';
        const hasGrade = typeof rawGrade === 'number';

        if (hasTestResult) {
            entries.push(` ${Math.round(testResult * 100)}%`);
        } else if (hasGrade) {
            entries.push(' -%');
        }

        if (hasGrade) {
            entries.push(` ${Math.round(rawGrade * 100)}%`);
        }

        this.description = entries.length > 0 ? entries.join('') : undefined;
    }
    
    private setupTooltip(): void {
        const lines: string[] = [];
        const unreadCount = this.submissionGroup?.unread_message_count
            ?? this.courseContent?.unread_message_count ?? 0;
        const budget = (b: ReturnType<typeof testBudget>) => b.max === null ? `${b.used}` : `${b.used} ${say('of', 'von')} ${b.max}`;

        // An empty path would read as a blank "Repository:" line.
        if (this.submissionGroup?.repository?.full_path) {
            lines.push(`Repository: ${this.submissionGroup.repository.full_path}`);
        }

        // Handle both course_content_type (singular) and course_content_types (plural)
        const tooltipContentType = this.contentType
            || (this.courseContent as any)?.course_content_type
            || (this.courseContent as any)?.course_content_types;
        if (tooltipContentType) {
            lines.push(`${say('Type', 'Typ')}: ${localizedTitle(tooltipContentType, uiLanguage()) || tooltipContentType.slug}`);
        }

        if (unreadCount > 0) {
            lines.push(`${say('Unread messages', 'Ungelesene Nachrichten')}: ${unreadCount}`);
        }

        // Attempts and points
        const tests = testBudget(this.courseContent as any, this.submissionGroup as any);
        if (tests.max !== null || typeof (this.courseContent as any)?.result_count === 'number') {
            lines.push(`${say('Test runs', 'Testläufe')} (${testRunLetter()}): ${budget(tests)}`);
        }

        const submissions = submissionBudget(this.courseContent as any, this.submissionGroup as any);
        if (submissions.max !== null || typeof this.submissionGroup?.count === 'number') {
            lines.push(`${say('Submissions', 'Abgaben')} (${submissionLetter()}): ${budget(submissions)}`);
        }

        // Show result percentage (0..1 -> percent) above grading
        const resultVal = this.courseContent?.result?.result as number | undefined;
        const rawGrade = this.submissionGroup?.grading as number | undefined;
        if (typeof resultVal === 'number') {
            lines.push(`${say('Result', 'Ergebnis')}: ${(resultVal * 100).toFixed(2)}%`);
        } else if (typeof rawGrade === 'number') {
            // Names what the row's "-%" stands for.
            lines.push(say('Result: not tested yet', 'Ergebnis: noch nicht getestet'));
        }

        // Show grading percentage (0..1 -> percent)
        if (typeof rawGrade === 'number') {
            lines.push(`${say('Grading', 'Bewertung')}: ${(rawGrade * 100).toFixed(2)}%`);
        }
        const graderName = extractGraderName(this.submissionGroup);
        if (graderName) {
            lines.push(`${say('Graded by', 'Bewertet von')}: ${graderName}`);
        }

        // Additional grading details and team members
        // Use courseContent.status (works for both assignments and units) with fallback to submissionGroup.status
        const status = (this.courseContent as any)?.status || this.submissionGroup?.status;
        if (status) {
            lines.push(`Status: ${statusLabel(status)}`);
        }
        if (this.submissionGroup?.members && this.submissionGroup.members.length > 1) {
            lines.push(say('Team members:', 'Teammitglieder:'));
            for (const member of this.submissionGroup.members) {
                lines.push(`  - ${member.full_name || member.username}`);
            }
        }

        if (this.gitBadges) {
            lines.push(...assignmentGitTooltipLines(this.gitBadges));
        }

        this.tooltip = lines.join('\n');
        this.setupAccessibility(localizedTitle(tooltipContentType, uiLanguage()) || tooltipContentType?.slug, unreadCount);
    }

    /**
     * What a screen reader announces for the row. Without it VS Code reads the
     * tooltip, which does not contain the title (integration round 1, N17).
     */
    private setupAccessibility(typeTitle: string | undefined, unreadCount: number): void {
        const parts = [this.courseContent.title || this.courseContent.path];
        if (typeTitle) parts.push(typeTitle);
        const result = this.courseContent?.result?.result;
        if (typeof result === 'number') {
            parts.push(say(`last tested ${Math.round(result * 100)}%`, `zuletzt getestet: ${Math.round(result * 100)} %`));
        }
        // Says what the badge shows: whether the tested version was submitted,
        // not merely whether anything was (computor-org/issues#404).
        const badge = assignmentBadge(this.courseContent);
        if (badge === 'success-submitted' || badge === 'failure-submitted' || badge === 'submitted') {
            parts.push(say('submitted', 'abgegeben'));
        } else if (this.courseContent?.submitted) {
            parts.push(say('another version submitted', 'eine andere Version abgegeben'));
        }
        if (unreadCount > 0) {
            parts.push(say(`${unreadCount} unread messages`, `${unreadCount} ungelesene Nachrichten`));
        }
        if (isHidden(this.courseContent)) parts.push(say('hidden', 'ausgeblendet'));
        this.accessibilityInformation = { label: parts.join(', ') };
    }


    private setupContextValue(): void {
        const contexts: string[] = ['studentCourseContent'];

        // Add content type context
        if (this.isAssignment()) {
            contexts.push('assignment');
        } else {
            contexts.push('reading');
        }
        
        // Add repository / mode context (course-level git). `annotateCourseGit`
        // has rewritten `directory` to the absolute local path when the course
        // has a git binding, and stamped the student-repo mode — so treat an
        // absolute directory as "has a repository" and its existence as cloned.
        const dir = (this.courseContent as any).directory as string | undefined;
        const mode = (this.courseContent as any).__studentRepoMode as string | undefined;
        if (this.isAssignment() && dir && path.isAbsolute(dir)) {
            contexts.push('withRepository');
            contexts.push(fs.existsSync(dir) ? 'cloned' : 'notCloned');
            if (mode === 'managed') contexts.push('gitManaged');
            else if (mode === 'external') contexts.push('gitExternal');
            else if (mode === 'download') contexts.push('gitDownload');
        } else if (hasExampleAssigned(this.courseContent)) {
            contexts.push('hasExample');
        }
        
        // Add team context
        if (this.submissionGroup && this.submissionGroup.max_group_size && this.submissionGroup.max_group_size > 1) {
            contexts.push('team');
        } else if (this.submissionGroup) {
            contexts.push('individual');
        }
        
        // Add grading context
        if (this.submissionGroup && typeof (this.submissionGroup as any).grading === "number") {
            contexts.push('graded');
        }

        // Only ever true for staff rehearsing as a student (issue #338). LAST,
        // because every menu clause anchors on the segments before it — leading
        // the value cost a hidden row its icons and context menu (#353). Staff
        // keep every action; the server refuses students on its own.
        if (isHidden(this.courseContent as any)) {
            contexts.push('hidden');
        }

        this.contextValue = contexts.join('.');
    }
    
    getRepositoryPath(): string {
        // `annotateCourseGit` rewrites `directory` to the absolute local path
        // ({repoRoot}/{dir}) once the course's git binding is resolved. Until then
        // it's relative and we can't resolve a local path.
        const directory = (this.courseContent as any).directory as string | undefined;
        return directory && path.isAbsolute(directory) ? directory : '';
    }
}

// File system item for showing files and folders under assignments
export class FileSystemItem extends TreeItem {
    constructor(
        public readonly name: string,
        public readonly uri: vscode.Uri,
        public readonly type: vscode.FileType,
        /** Repo root that bounds every filesystem action on this node. */
        public readonly repoRoot?: string,
        /** Set so a mutation can refresh the containing node; the provider has
         *  no getParent and trackTree keeps its parent map to itself. */
        public readonly parent?: vscode.TreeItem
    ) {
        super(
            name,
            type === vscode.FileType.Directory 
                ? vscode.TreeItemCollapsibleState.Collapsed 
                : vscode.TreeItemCollapsibleState.None
        );
        
        this.id = uri.fsPath;
        this.resourceUri = uri;
        
        if (type === vscode.FileType.File) {
            this.command = studentOpenFileCommand(uri);
            this.contextValue = 'studentFile';
            
            // Set appropriate icon based on file extension
            const ext = path.extname(name).toLowerCase();
            if (['.ts', '.js', '.tsx', '.jsx'].includes(ext)) {
                this.iconPath = new vscode.ThemeIcon('file-code');
            } else if (['.json', '.xml', '.yaml', '.yml'].includes(ext)) {
                this.iconPath = new vscode.ThemeIcon('file-code');
            } else if (['.md', '.txt'].includes(ext)) {
                this.iconPath = new vscode.ThemeIcon('file-text');
            } else if (['.png', '.jpg', '.jpeg', '.gif', '.svg'].includes(ext)) {
                this.iconPath = new vscode.ThemeIcon('file-media');
            } else {
                this.iconPath = new vscode.ThemeIcon('file');
            }
        } else {
            this.contextValue = 'studentFolder';
            this.iconPath = new vscode.ThemeIcon('folder');
        }
        
        this.tooltip = uri.fsPath;
    }
}
