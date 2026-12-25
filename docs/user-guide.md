# User Guide

This guide covers how to use the Computor VS Code Extension as a student, tutor, or lecturer.

After you sign in, the **Welcome to Computor** page opens: your courses, a
step-by-step start on your first assignment, the help pages, what the Git
colours in the editor mean, and a pointer to the browser or desktop edition.
Reopen it with **Computor: Welcome and Help** or the question-mark icon at the
top of the Student, Tutor and Lecturer views; untick *Show this page when
Computor starts* to stop it opening by itself.

When you open a hosted workspace from a course, the Student view opens that
course directly and shows its welcome or first released exercise instructions.
This also switches an already-running workspace to the course you launched.
Reading instructions does not clone a repository; expand an exercise when you
are ready to work. The Student view then shows only that course. To choose a
different course, click the course name in the status bar, the ⇄ **Switch
Course** icon at the top of the Student view or on the course row's right-click
menu, or run **Computor Student: Switch Course**.

## Table of Contents

- [Getting Started](#getting-started)
- [Student Guide](#student-guide)
- [Tutor Guide](#tutor-guide)
- [Lecturer Guide](#lecturer-guide)
- [Common Tasks](#common-tasks)
- [Troubleshooting](#troubleshooting)

## Getting Started

### Initial Setup

1. **Open a folder** in VS Code
   - The extension requires an open workspace to function
   - Use `File > Open Folder` to open or create a folder

2. **Login to Computor**
   - Open the command palette (`Ctrl+Shift+P` or `Cmd+Shift+P`)
   - Run `Computor: Change Backend URL` and enter your institution's backend URL
     (the default is `http://localhost:8000`, a local development backend)
   - Run: `Computor: Login`
   - Your browser opens your institution's single sign-on page; sign in there and
     return to VS Code when the page shows **Signed in to Computor**
   - For automation or headless workspaces, run `Computor: Sign in with API Token`
     instead, or set the `COMPUTOR_AUTH_TOKEN` environment variable

3. **Access your view**
   - After login, the appropriate view(s) appear in the activity bar
   - Click the icon to open your role view:
     - 📖 Student view
     - 👤 Tutor view
     - 🎓 Lecturer view

### Configuration

#### Backend URL
Change the backend URL at any time:
- Command: `Computor: Change Backend URL`

#### User Profile
Edit your profile information:
- Click the account icon in the view title bar
- Command: `Computor: Edit Profile`

---

## Student Guide

As a student, you can browse courses, work on assignments, run tests, and submit your work.

### Browsing Courses

1. Open the **Computor Student** view from the activity bar
2. Browse the tree structure:
   ```
   Course Name
   ├── 📁 Course Group (optional)
   ├── 📄 Content Item
   └── 📝 Assignment
   ```

### Working on Assignments

#### Your Course Repository

All assignments of a course live in one repository that belongs to you. It is
created and downloaded automatically the first time you open the course; if
that failed, right-click the course → `Set up Repository`. Click an assignment
to read its task, and expand it to see its files.

#### Run Tests

1. Click the **beaker** icon next to the assignment
   - Or right-click → `Test Assignment`
2. Computor commits and uploads your work and runs the tests on the server
3. View results in the **Test Results** panel (bottom panel)
4. Click on failed tests to jump to the code they are about

#### Commit Changes

1. Make your code changes
2. Click the **git commit** icon next to the assignment
   - Or right-click → `Commit Assignment`
3. Changes are committed and pushed to your repository

All the assignments of a course share one repository, so `Commit Course` on the
course row saves everything you have worked on in one step.

#### Managing Files in an Assignment

Right-click an assignment or any file inside it:

- `New File…` / `New Folder…`
- `Copy File…` / `Move File…` — pick a destination inside the same assignment
- `Delete File` / `Delete Folder`
- `Rename…`, `Duplicate`, `Cut` / `Copy` / `Paste`
- `Copy Path`, `Copy Relative Path`, `Reveal in File Explorer`

Everything happens locally until you commit. `.git` and the assignment's own
`README.md` / `mediaFiles` are managed by Computor and cannot be changed.

#### Restoring Material You Deleted

Right-click the course → `Update Repository from Template`. It merges any newly
released material and restores every file the course template has that your
folder does not. Files you still have are left untouched, so to get a fresh copy
of a ruined file you delete it first (copy it elsewhere if you want to keep your
version).

#### Keeping a Copy of Your Work

Right-click the course → `Export Course Examples…` packs the assignments on disk
into a ZIP. In the browser it is saved under `exports/` in your workspace and
downloaded to your computer, so your work outlives your enrolment.

#### Submit Assignment

1. Test your latest work: Computor submits the tested commit
2. Click the **cloud upload** icon next to the assignment
   - Or right-click → `Submit`
3. The submission is created on the backend
4. You can view submission details by right-clicking → `View Details`

### Viewing Feedback

- **Test Results**: Click `Show Test Results` on any assignment
- **Messages**: Right-click on content → `Show Messages` for announcements
- **README Preview**: Click the preview icon to see assignment instructions

### Tips for Students

- **Commit often**: Use `Commit Course` or `Commit Assignment` regularly to save your progress
- **Test before submitting**: Always run the tests before final submission
- **Check messages**: Lecturers and tutors may post important updates
- **Multiple courses**: You can work on multiple courses; each assignment is isolated

---

## Tutor Guide

As a tutor, you can monitor students, clone their repositories, review their work, and provide grades and feedback.

### Filtering Students

Use the **Courses & Members** view to pick the student to review:

1. Open the **Computor Tutor** view
2. Click a course in **Courses & Members**
3. Use **Course Groups** to narrow the member list to one group
4. Click a member to load their content into the **Courses** view
5. Click the tutor item in the status bar (command **Reset Filters**) to clear the selection

### Viewing Student Work

The **Courses** view starts with three rows repeating your selection, followed by
the student's units and assignments:
```
Course
Course Group
Student Name
├── Unit 1
│   ├── Assignment 1
│   └── Assignment 2
```

Clicking an assignment downloads the student's latest submission and the
reference solution.

### Cloning Student Repositories

1. Expand the student's assignment
2. Click the **cloud download** icon on its repository folder
   - Or right-click → `Clone Student Repository`
3. The repository is cloned with the student's latest work

**Note**: You need repository access tokens configured. See [Managing Repository Tokens](#managing-repository-tokens).

### Updating Student Repositories

If a student has made new commits since you cloned:
1. Click the **sync** icon
   - Or right-click → `Update Student Repository`
2. The latest changes are pulled

### Grading Students

1. Find the student's assignment
2. Click the grading icon, or right-click → `Grading…`
3. Enter the grade, a number between 0.00 and 1.00
4. Pick the grading status (`corrected`, `correction_necessary`,
   `improvement_possible` or `not_reviewed`)
5. For a correction status, the message conversation opens so you can tell the
   student what to change

### Comparing with the Reference Solution

To compare student work with the reference solution:
1. Expand the assignment; **References** holds the reference solution
2. Right-click a file under **Submissions** → `Compare with Reference`
3. A diff opens against the same file in the reference

### Providing Feedback

- **Messages**: Right-click → `Show Messages` to post messages
- **Comments**: Right-click on student → `Show Comments` for private notes
- **Grades**: Use the grading interface for official feedback

### Managing Repository Tokens

Tutors need GitLab Personal Access Tokens (PAT) to clone student repositories.

1. Command: `Computor: Manage Repository Tokens`
2. Pick a GitLab instance, or **Add New GitLab Instance** and enter its URL
   (e.g., `https://gitlab.example.com`)
3. For a known instance, choose **Update Token**, **Remove Token** or **Test Token**
4. Enter your GitLab Personal Access Token
5. Tokens are stored securely and used automatically

**Creating a GitLab PAT**:
- Go to your GitLab instance → Settings → Access Tokens
- Create token with `read_repository` scope
- Copy and paste into Computor

---

## Lecturer Guide

As a lecturer, you can create and manage courses, course content, examples, and monitor the entire teaching process.

### Course Management

#### Viewing Courses

The lecturer tree shows your organizational structure:
```
Organization
├── Course Family
│   ├── Course
│   │   ├── 📂 Contents
│   │   ├── 📊 Content Types
│   │   └── 👥 Groups
```

#### Creating Course Content

1. Right-click on `Contents` (or on a unit) → `Create Unit` or `Create Assignment`
2. Enter content details:
   - Title
   - Content type
3. The content item is created

Content can be nested (hierarchical structure).

#### Creating Course Content Types

Content types define the nature of assignments:

1. Right-click on `Content Types` → `Create Content Type`
2. Configure:
   - Content kind (submittable or not)
   - Name (e.g., "Homework", "Lab", "Exam")
   - Color: pick one of the preset colors, one of **My colors**, or **Other color…** to type a
     hex, `rgb()`, `hsl()` or CSS color name (a typed color is added to **My colors**)
3. Use this type when creating course content

To change a type's color later, click the type: its page shows the color picker, the preset
colors and **My colors**. Click a swatch, then **Save Changes**. **Add to my colors** keeps the
current color for your other content types; on a color from **My colors** the same button
removes it. **My colors** is stored in VS Code for you, not on the course.

#### Creating Course Groups

Groups organize students:

1. Right-click on `Groups` → `Create Course Group`
2. Enter group name
3. Students can be assigned to groups

#### Managing Course Content

- **Rename**: Right-click → `Rename Title...`
- **Delete**: Right-click → `Delete`
- **Change Type**: Right-click → `Change Content Type`
- **View Details**: Right-click → `Show Details`

### Example Repository Management

Examples are reusable assignment templates stored in a central repository.

#### Browsing Examples

The **Examples** view shows all available examples:
```
Example Repository
├── Category 1
│   ├── Example A
│   └── Example B
```

#### Searching and Filtering Examples

Use the toolbar icons:
- **🔍 Search**: Search by title, identifier, or tags
- **🏷️ Filter by Tags**: Select multiple tags
- **📂 Filter by Category**: Select a category
- **❌ Clear Search**, **Clear Category Filter** or **Clear Tags Filter** (on the row of an active filter under **Filters**): Reset that filter

#### Checking Out Examples

1. Find the example in the tree
2. Right-click → `Checkout Latest` (or `Checkout Version...` for an older version)
3. The example is downloaded to your workspace

Related commands:
- **Checkout Latest (Filtered)**: Download all currently visible examples
- **Checkout Multiple Examples** (command palette): Not implemented yet; the command only says so

#### Uploading Examples

**Upload an existing example (after modifications)**:
1. Make changes to a checked-out example
2. Right-click on the example → `Upload Example`
3. The updated version is uploaded

**Upload as new example**:
1. Run `Computor Examples: Upload as New Example` from the command palette
2. Select the example's `meta.yaml` in your workspace
3. Choose the example repository to upload to

**Upload from ZIP**:
1. Right-click on example repository root → `Upload Examples from ZIP`
2. Select a ZIP file containing one or more examples
3. Each subfolder becomes a separate example

#### Creating Course Content from Examples

Link an example to course content:

1. Right-click on an example → `Create Assignment in Course`
2. Select target course
3. Select parent content (or root)
4. Enter assignment details
5. Assignment is created and linked to the example

Or assign to existing content: drag the example from the Examples view onto
the assignment in the course tree.

#### Example File Management

When viewing an example's files:
- **Rename**: Right-click → `Rename`
- **Delete**: Right-click → `Delete`
- **Reveal in Explorer**: Open in VS Code file explorer

### Releasing Course Content

Students can't see content until it's released:

1. Right-click on the course, its `Contents` folder, or a specific content item → `Release Content`
2. The release covers the row you clicked: the whole course, or that item
3. Content becomes visible to students

### Viewing Student Progress

- **Messages**: Right-click → `Show Messages` to see discussions
- **Member Comments**: Right-click → `Show Comments` for student notes
- **Open Remote Repository**: Right-click on course → `Open Remote Repository`

### Assignment Files

An assignment's files come from the example assigned to it, so you edit them in the
Examples view (check the example out, edit, upload a new version) and then release
the content to students. There is no file creation on the course tree: what it can
show you is a local copy of the assignments repository, and that copy is only ever
pulled — anything written into it would never reach students.

Assignments are leaves in the course tree — they do not expand. To see what is
currently released for one, right-click the assignment → `Reveal Released Files`.

### Test and Submission Limits

Right-click an assignment → `Set Max Test Runs...` or `Set Max Submissions...`, or
edit both in `Show Details`. Leave the value empty for unlimited; `0` means the
student gets none.

### Documents

The **Documents** view holds the material served to students at `/docs` — slide
decks, handouts, data files that assignments link to. It mirrors the course tree:
organization → course family → course, each with its own documents.

**Where things are.** Documents live on the server. Your workspace keeps a copy of
the ones you have opened, so each row says how the two compare: no badge means they
match, `· on server` means you have no copy yet (clicking fetches one),
`● changed here` means your copy differs, `● not published` means it exists only in
your workspace, and `⟳ newer on server` means someone else moved ahead of you.

**Viewing.** Images, PDFs and HTML documents render in the editor. Anything else
opens in whatever editor VS Code has for it.

**Getting files out.** Right-click → `Download to My Computer...` on a document, a
folder or a whole course. Folders arrive as a ZIP. This reaches the machine you are
sitting at, unlike `Download`, which fetches into your workspace.

**Getting files in.** Right-click a folder or course → `Upload Files from My
Computer...` or `Upload Folder from My Computer...`. Use these when the source is on
your laptop — a PowerPoint or Keynote file that was never on the server. Uploading
publishes immediately: there is no separate release step.

**Linking from an assignment.** Right-click → `Copy Public URL` gives the address the
document is served at.

**Who may change what.** Course documents need lecturer or higher in that course,
course-family and organization documents need developer or higher, and system
documents are admin-only.

**Deleting.** There is no undo, no history and no trash, and other assignments may
link to what you remove — so deleting a folder asks you to type its name.

---

## Common Tasks

### Checking Backend Connection

Test connectivity to the backend:

1. Command: `Computor: Check Backend Connection`
2. Results show:
   - Backend status
   - Authentication status
   - User information

### Viewing Messages

Messages are used for announcements and discussions:

1. Right-click on any course or content item
2. Select `Show Messages`
3. A webview opens with the message thread
4. You can post new messages and reply

### Settings

Access extension settings:

1. Command: `Computor: Settings`
2. Configure:
   - Backend URL
   - Git name and email
   - Repository provider tokens

---

## Troubleshooting

### Login Issues

**Problem**: "Sign-in not completed" or "Login failed"

**Solutions**:
- Verify backend URL is correct (`Computor: Change Backend URL`)
- Complete the sign-in in the browser window that `Computor: Login` opens
- Ensure backend is accessible (try in browser)
- In a hosted or remote workspace, browser sign-in is not available: restart the
  workspace from the Computor web app or use `Computor: Sign in with API Token`

### Repository Clone Fails

**Problem**: "Failed to clone repository"

**Solutions**:
- **Students**: Ensure you have access to the course
- **Tutors**: Check GitLab tokens are configured (`Manage Repository Tokens`)
- Verify git is installed (`git --version` in terminal)
- Check network connectivity to GitLab

### GitLab Token Issues

**Problem**: "Authentication failed" when cloning student repositories

**Solutions**:
- Run `Computor: Manage Repository Tokens`
- Ensure token is for the correct GitLab origin
- Verify token has `read_repository` or `write_repository` scope
- Check token hasn't expired in GitLab

### Test Execution Fails

**Problem**: Tests don't run or show errors

**Solutions**:
- Ensure the course repository is set up and uploading works (no `⚠` on the row;
  otherwise run `Fix Repository Authentication` on the course)
- Check the remaining test runs shown on the assignment row
- Check test output in Test Results panel for specific errors

### Views Not Showing

**Problem**: Student/Tutor/Lecturer view doesn't appear

**Solutions**:
- Log out and log back in
- Check that your account has the appropriate role
- Contact administrator to verify role assignment
- Try reloading VS Code window

### Backend Connection Issues

**Problem**: "Cannot connect to Computor."

**Solutions**:
- Check backend URL in settings
- Verify backend is running
- Test network connectivity
- Check firewall/proxy settings
- Use `Computor: Check Backend Connection` to diagnose

### Workspace Marker Issues

**Problem**: Extension asks for login repeatedly

**Solutions**:
- Ensure you have an open folder in VS Code
- Check that `.computor` file exists in workspace root
- Re-run login to recreate the file
- Ensure workspace folder has write permissions

### Performance Issues

**Problem**: Extension is slow or unresponsive

**Solutions**:
- Clear extension cache (restart VS Code)
- Reduce number of open repositories
- Check backend server performance
- Disable unused views

### Example Upload Fails

**Problem**: "Failed to upload"

**Solutions**:
- Ensure folder structure is valid
- Check for required files (e.g., `meta.yaml`)
- Verify file sizes aren't too large
- Check backend logs for specific errors

---

## Keyboard Shortcuts

The extension uses VS Code command palette for all actions. Common workflow:

1. `Ctrl+Shift+P` (or `Cmd+Shift+P`) - Open command palette
2. Type `Computor:` to see all available commands
3. Select the desired command

You can assign custom keyboard shortcuts to frequently used commands:

1. File → Preferences → Keyboard Shortcuts
2. Search for `Computor`
3. Add your preferred shortcut

---

## Tips and Best Practices

### For Students
- **Save frequently**: Commit your work often, not just before submission
- **Test first**: Always run tests before submitting
- **Read messages**: Check for announcements from lecturers and tutors
- **Ask questions**: Use the message system to communicate with instructors

### For Tutors
- **Use filters**: Filter students to focus on specific groups or assignments
- **Compare with the reference**: Compare student work with the reference solution
- **Provide detailed feedback**: Use both grades and comments
- **Batch grading**: Use filters to grade multiple students efficiently

### For Lecturers
- **Use examples**: Create reusable examples for common assignment types
- **Organize with groups**: Use course groups to organize students
- **Progressive release**: Release content gradually throughout the course
- **Monitor progress**: Regularly check student submissions and messages
- **Use content types**: Define clear content types for different assessment methods

---

## Getting Help

- **Check this documentation**: Most common questions are answered here
- **Contact your administrator**: For account or access issues
- **Report bugs**: Click **Report problem** in the status bar or run `Computor: Report a Problem`. A form opens where you describe the problem; the backend files it with the maintainers for you, and your name is not part of the issue. A screenshot is optional and never taken automatically — take one yourself, crop out anything personal, then paste or drop it into the form. Whatever you write or attach becomes part of the issue, so leave out names, email addresses, student numbers and grades. The button only appears on deployments that have problem reporting configured.
- **Feature requests**: Suggest improvements through your organization

---

## Appendix: File Structure

### Workspace Structure

When using Computor, your workspace might look like:

```
my-workspace/
├── .computor                    # Extension marker file
├── student/                     # Course repositories, one per course
│   └── <course repository>/
│       ├── assignment-1/
│       └── assignment-2/
├── review/                      # Tutors: downloaded submissions and references
└── examples/                    # Checked-out examples
    ├── example-sorting/
    └── example-graphs/
```

### .computor Marker File

The `.computor` file stores workspace-specific settings:

```json
{
  "backendUrl": "http://localhost:8000"
}
```

This file is created automatically on first login.

### meta.yaml (Example Metadata)

Examples may contain a `meta.yaml` file with metadata:

```yaml
title: Sorting Algorithms
category: Algorithms
keywords:
  - sorting
  - quicksort
  - mergesort
description: Implementation of common sorting algorithms
```

This file is used when uploading examples to the repository.
