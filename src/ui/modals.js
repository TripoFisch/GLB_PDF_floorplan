/**
 * Shared Error and Success feedback modal helpers.
 */
import { $ } from '../state/app-state.js';

export function showError(title, message) {
  const modal = $('#error-modal');
  if (!modal) return;
  const icon = modal.querySelector('.modal-icon');
  icon?.classList.add('error');
  if (icon) icon.style.color = '';
  const titleEl = $('#error-title');
  const msgEl = $('#error-message');
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  modal.hidden = false;

  const dismiss = $('#btn-error-dismiss');
  if (dismiss) {
    dismiss.onclick = () => {
      modal.hidden = true;
    };
  }
}

export function showSuccess(title, message) {
  const modal = $('#error-modal');
  if (!modal) return;
  const icon = modal.querySelector('.modal-icon');
  icon?.classList.remove('error');
  if (icon) icon.style.color = 'var(--accent-green)';
  const titleEl = $('#error-title');
  const msgEl = $('#error-message');
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  modal.hidden = false;

  const dismiss = $('#btn-error-dismiss');
  if (dismiss) {
    dismiss.onclick = () => {
      modal.hidden = true;
      icon?.classList.add('error');
      if (icon) icon.style.color = '';
    };
  }
}
