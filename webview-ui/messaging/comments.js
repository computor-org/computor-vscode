(function () {
  // Shared runtime (base.js). formatDateTime matches the old local
  // formatDate (toLocaleString, i.e. date + time).
  const { vscode, escapeHtml, formatDateTime: formatDate, el, createStore, say } = window.ComputorWebview;
  // Shared with the messages view (shared/messageThreads.js): written-time
  // order and the "edited" test.
  const { compareWritten, isEdited } = window.ComputorWebview.messageThreads;

  const { state, setState } = createStore({
    courseMemberId: undefined,
    title: say('Comments', 'Kommentare'),
    comments: [],
    loading: false,
    error: undefined,
    ...(window.__INITIAL_STATE__ || {})
  }, render);

  const root = () => document.getElementById('app');

  function renderMarkdown(text) {
    if (!text) return '';
    if (typeof window.marked !== 'undefined') {
      // Comment bodies are other users' content: sanitize the rendered HTML so
      // raw HTML in the source can't inject markup or image beacons.
      return window.ComputorWebview.sanitizeHtml(window.marked.parse(text));
    }
    return escapeHtml(text).replace(/\n/g, '<br/>');
  }

  // ComputorWebview.el with the legacy options shape: children live in the
  // options object and null/undefined attribute values mean "omit" (el would
  // stringify them via setAttribute).
  function createElement(tag, options = {}) {
    const { children, attributes, ...props } = options;
    if (attributes) {
      props.attributes = Object.fromEntries(
        Object.entries(attributes).filter(([, value]) => value !== undefined && value !== null)
      );
    }
    return el(tag, props, children);
  }

  // When the comment was written, and an "Edited" badge with the edit time
  // on hover if it was changed since.
  function renderWhen(comment) {
    const children = [
      createElement('span', { textContent: formatDate(comment.created_at || comment.updated_at) })
    ];
    if (isEdited(comment)) {
      const editedAt = formatDate(comment.updated_at);
      children.push(
        createElement('span', {
          className: 'badge xs badge-muted comment-edited',
          textContent: say('Edited', 'Bearbeitet'),
          attributes: { title: say(`Last edited on ${editedAt}`, `Zuletzt bearbeitet am ${editedAt}`) }
        })
      );
    }
    return createElement('span', { className: 'comment-meta-when', children });
  }

  function renderComments(container) {
    container.innerHTML = '';

    if (state.loading) {
      container.appendChild(
        createElement('div', {
          className: 'empty-state',
          textContent: say('Loading comments…', 'Kommentare werden geladen …')
        })
      );
      return;
    }

    if (state.error) {
      container.appendChild(
        createElement('div', {
          className: 'error-state',
          textContent: state.error
        })
      );
      return;
    }

    if (!state.comments || state.comments.length === 0) {
      container.appendChild(
        createElement('div', {
          className: 'empty-state',
          textContent: say('No comments yet.', 'Noch keine Kommentare.')
        })
      );
      return;
    }

    // By when a comment was written, so an edit neither moves it nor changes
    // its time; the edit is an "Edited" badge (computor-org/issues#503).
    state.comments
      .slice()
      .sort(compareWritten)
      .forEach((comment) => {
        const card = createElement('article', { className: 'comment-card' });

        const authorName = comment.transmitter?.user
          ? `${comment.transmitter.user.given_name || ''} ${comment.transmitter.user.family_name || ''}`.trim() || comment.transmitter.user.username || comment.transmitter.user.email
          : comment.transmitter_id || say('Unknown', 'Unbekannt');

        card.appendChild(
          createElement('div', {
            className: 'comment-meta',
            children: [
              createElement('span', { textContent: authorName }),
              renderWhen(comment)
            ]
          })
        );

        card.appendChild(
          createElement('div', {
            className: 'comment-body markdown-body',
            innerHTML: renderMarkdown(comment.message)
          })
        );

        const actions = createElement('div', { className: 'comment-actions' });

        const editBtn = createElement('button', {
          className: 'btn secondary sm',
          textContent: say('Edit', 'Bearbeiten'),
          attributes: { type: 'button' }
        });
        editBtn.addEventListener('click', () => {
          vscode.postMessage({
            command: 'editComment',
            data: { commentId: comment.id }
          });
        });
        actions.appendChild(editBtn);

        const deleteBtn = createElement('button', {
          className: 'btn ghost sm',
          textContent: say('Delete', 'Löschen'),
          attributes: { type: 'button' }
        });

        deleteBtn.addEventListener('click', () => {
          vscode.postMessage({
            command: 'requestDeleteComment',
            data: { commentId: comment.id, courseMemberId: state.courseMemberId }
          });
        });

        actions.appendChild(deleteBtn);
        card.appendChild(actions);

        container.appendChild(card);
      });
  }

  function render() {
    const mount = root();
    if (!mount) return;

    mount.innerHTML = '';

    const view = createElement('div', { className: 'view-root' });

    const header = createElement('div', { className: 'view-header' });
    header.appendChild(
      createElement('h1', {
        textContent: state.title || say('Comments', 'Kommentare')
      })
    );

    const toolbar = createElement('div', { className: 'toolbar' });
    const refreshBtn = createElement('button', {
      className: 'btn secondary',
      textContent: say('Refresh', 'Aktualisieren'),
      attributes: { type: 'button' }
    });
    refreshBtn.addEventListener('click', () => {
      setState({ loading: true });
      vscode.postMessage({ command: 'refreshComments' });
    });
    toolbar.appendChild(refreshBtn);

    const commentsContainer = createElement('div', { className: 'comments-container' });
    renderComments(commentsContainer);

    view.appendChild(header);
    view.appendChild(toolbar);
    view.appendChild(commentsContainer);

    mount.appendChild(view);
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message) return;

    switch (message.command) {
      case 'updateComments':
        setState({ comments: message.data || [], loading: false });
        break;
      case 'setLoading':
        setState({ loading: Boolean(message.data?.loading) });
        break;
      case 'setError':
        setState({ error: message.data, loading: false });
        break;
      case 'updateState':
      case 'update':
        setState(message.data || {});
        break;
      default:
        break;
    }
  });

  // The list redraws from state, so a new language keeps what is loaded.
  window.ComputorWebview.onLanguageChange(() => render());

  document.addEventListener('DOMContentLoaded', () => {
    render();
  });
})();
