// Store settings → Account details: the seller's PAN, GSTIN and payout bank account.
// Approved sellers can replace them here (for example, details given at registration that were
// placeholders); Mithren Agro checks the new ones with the proof uploaded on Documents.

import { html, on, $ } from '../ui/dom.js';
import { field, badge, showFieldErrors } from '../ui/components.js';
import { toast } from '../ui/overlay.js';
import * as api from '../api.js';
import { RE } from '../application.js';
import { SELLER_SUPPORT_EMAIL } from '../lib.js';
import type { Seller } from '../types.js';

interface ServerDetails {
  sellerId: string;
  pan: string | null;
  gstin: string | null;
  bank: { holder: string; ifsc: string; last4: string } | null;
}

const maskPan = (pan: string | null | undefined) => (pan ? `${pan.slice(0, 2)}•••••${pan.slice(-3)}` : '—');

/** The card's shell; its contents are filled in by wireAccountDetails. */
export const accountDetailsCard = () =>
  html`<section class="card" id="account" aria-labelledby="account-h">
    <div class="card-head"><h2 class="card-title" id="account-h">Account details</h2><div data-slot="account-action"></div></div>
    <div data-slot="account-body" aria-live="polite"><p class="muted" role="status">Loading account details…</p></div>
  </section>`;

async function loadServerDetails(): Promise<ServerDetails | null> {
  const [me, shop, bank] = await Promise.all([api.auth.me(), api.shopDetails.current(), api.shopDetails.currentBank()]);
  if (!me?.seller_id || !shop) return null;
  return {
    sellerId: me.seller_id,
    pan: shop.pan_number,
    gstin: shop.gstin,
    bank: bank ? { holder: bank.account_holder_name, ifsc: bank.ifsc_code, last4: bank.last_4_digits } : null,
  };
}

export function wireAccountDetails(root: HTMLElement, seller: Seller) {
  const card = $('#account', root);
  if (!card) return;
  const body = $('[data-slot=account-body]', card)!;
  const action = $('[data-slot=account-action]', card)!;
  // Editing needs the server session and an approved (not suspended) account.
  const canEdit = () => api.sellerSession.isSignedIn() && seller.status === 'approved';
  let server: ServerDetails | null = null;
  let state: 'loading' | 'view' | 'edit' | 'error' = 'loading';

  const contact = html`
    <div><dt>Owner</dt><dd>${seller.ownerName}</dd></div>
    <div><dt>Email</dt><dd>${seller.email} ${seller.emailVerified ? badge('Verified', 'green') : badge('Unverified', 'amber')}</dd></div>
    <div><dt>Phone</dt><dd>${seller.phone} ${seller.phoneVerified ? badge('Verified', 'green') : badge('Unverified', 'amber')}</dd></div>`;

  const render = () => {
    action.innerHTML = state === 'view' && server && canEdit()
      ? html`<button type="button" class="btn btn-sm" data-action="edit-account">Edit legal and bank details</button>`.value
      : '';
    if (state === 'loading') {
      body.innerHTML = html`<p class="muted" role="status">Loading account details…</p>`.value;
      return;
    }
    if (state === 'error') {
      body.innerHTML = html`<dl class="kv">${contact}</dl>
        <p class="field-error" role="alert">Couldn’t load your PAN, GSTIN and bank details. Check your connection and try again.</p>
        <button type="button" class="btn btn-sm" data-action="reload-account">Try again</button>`.value;
      return;
    }
    if (state === 'edit' && server) {
      body.innerHTML = html`<form novalidate data-role="account-form">
        <p class="muted small">Enter the details exactly as they appear on your documents. After saving, upload proof of the new details on <a href="#/seller/documents">Documents</a> so Mithren Agro can check them.</p>
        <fieldset class="fieldset-plain"><legend class="card-subtitle">Tax details</legend>
          <div class="row-2">
            ${field({ name: 'pan', label: 'PAN', value: server.pan ?? '', placeholder: 'e.g. ABCDE1234F', hint: '10 characters, as on the PAN card.', attrs: 'maxlength="10" autocapitalize="characters" autocomplete="off" spellcheck="false"' })}
            ${field({ name: 'gstin', label: 'GSTIN', value: server.gstin ?? '', placeholder: 'e.g. 33ABCDE1234F1Z5', hint: 'Leave empty if you aren’t GST-registered.', attrs: 'maxlength="15" autocapitalize="characters" autocomplete="off" spellcheck="false"' })}
          </div>
        </fieldset>
        <fieldset class="fieldset-plain"><legend class="card-subtitle">Payout bank account</legend>
          <p class="muted small">${server.bank ? html`Current account: ${server.bank.holder} · ••••${server.bank.last4} · ${server.bank.ifsc}. Leave these empty to keep it.` : 'No bank account saved yet.'}</p>
          ${field({ name: 'holderName', label: 'Account holder name', placeholder: 'As printed on the passbook or cheque', attrs: 'maxlength="100" autocomplete="off"' })}
          <div class="row-2">
            ${field({ name: 'accountNumber', label: 'Account number', placeholder: '9 to 18 digits', attrs: 'inputmode="numeric" maxlength="18" autocomplete="off"' })}
            ${field({ name: 'accountNumberConfirm', label: 'Re-enter account number', placeholder: 'Type it again', attrs: 'inputmode="numeric" maxlength="18" autocomplete="off"' })}
          </div>
          ${field({ name: 'ifsc', label: 'IFSC', placeholder: 'e.g. SBIN0001234', hint: 'The branch code on your cheque or passbook.', attrs: 'maxlength="11" autocapitalize="characters" autocomplete="off" spellcheck="false"' })}
        </fieldset>
        <p class="field-error" data-role="account-error" role="alert" hidden></p>
        <div class="row-wrap">
          <button type="submit" class="btn btn-primary">Save details</button>
          <button type="button" class="btn" data-action="cancel-account">Cancel</button>
        </div>
      </form>`.value;
      ($('#f_pan', body) as HTMLInputElement | null)?.focus();
      return;
    }
    // View: the server's copy when signed in, otherwise this browser's.
    const pan = server ? server.pan : seller.pan;
    const gstin = server ? server.gstin : seller.gstin;
    const bankText = server
      ? server.bank ? `${server.bank.holder} · ••••${server.bank.last4} · ${server.bank.ifsc}` : '—'
      : `••••${seller.bank.last4} · ${seller.bank.ifsc}`;
    body.innerHTML = html`<dl class="kv">${contact}
        <div><dt>GSTIN</dt><dd class="mono">${gstin || '—'}</dd></div>
        <div><dt>PAN</dt><dd class="mono">${maskPan(pan)}</dd></div>
        <div><dt>Bank</dt><dd>${bankText}</dd></div>
      </dl>
      <p class="muted small">${canEdit() && server
        ? html`When you change these details, upload proof of the new ones on <a href="#/seller/documents">Documents</a>. Mithren Agro checks them before the next payout.`
        : seller.status === 'suspended'
          ? 'Your account is suspended, so these details can’t be changed.'
          : !api.sellerSession.isSignedIn()
            ? html`To change these details, connect your account to the Mithren server, or contact <a href="mailto:${SELLER_SUPPORT_EMAIL}">seller support</a>.`
            : 'You can change these details once your account is approved.'}</p>`.value;
  };

  const load = async () => {
    state = 'loading';
    render();
    if (!api.sellerSession.isSignedIn()) {
      server = null;
      state = 'view';
      return render();
    }
    try {
      server = await loadServerDetails();
      state = 'view';
    } catch {
      state = 'error';
    }
    render();
  };

  on(card, 'click', '[data-action=reload-account]', () => void load());
  on(card, 'click', '[data-action=edit-account]', () => {
    state = 'edit';
    render();
  });
  on(card, 'click', '[data-action=cancel-account]', () => {
    state = 'view';
    render();
    ($('[data-action=edit-account]', card) as HTMLButtonElement | null)?.focus();
  });

  card.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.dataset.role !== 'account-form' || !server) return;
    e.preventDefault();
    const val = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim();
    const pan = val('pan').toUpperCase();
    const gstin = val('gstin').toUpperCase();
    const holderName = val('holderName');
    const accountNumber = val('accountNumber').replace(/\s/g, '');
    const accountNumberConfirm = val('accountNumberConfirm').replace(/\s/g, '');
    const ifsc = val('ifsc').toUpperCase();
    const changingBank = !!(holderName || accountNumber || accountNumberConfirm || ifsc);

    const errors: Record<string, string> = {};
    if (pan && !RE.pan.test(pan)) errors.pan = 'PAN should be 10 characters, like ABCDE1234F.';
    if (gstin && !RE.gstin.test(gstin)) errors.gstin = 'GSTIN should be 15 characters, like 33ABCDE1234F1Z5.';
    if (changingBank) {
      if (holderName.length < 2) errors.holderName = 'Enter the account holder’s name.';
      if (!RE.account.test(accountNumber)) errors.accountNumber = 'Enter the account number: 9 to 18 digits.';
      else if (accountNumber !== accountNumberConfirm) errors.accountNumberConfirm = 'The account numbers don’t match.';
      if (!RE.ifsc.test(ifsc)) errors.ifsc = 'IFSC has 11 characters, like SBIN0001234.';
    }
    const errBox = $('[data-role=account-error]', form)!;
    showFieldErrors(form, errors);
    if (Object.keys(errors).length) {
      errBox.textContent = 'Please fix the highlighted fields.';
      errBox.hidden = false;
      return;
    }
    const patch: api.ShopDetailsPatch = {};
    if (pan !== (server.pan ?? '')) patch.pan_number = pan || null;
    if (gstin !== (server.gstin ?? '')) patch.gstin = gstin || null;
    if (!Object.keys(patch).length && !changingBank) {
      errBox.textContent = 'Nothing has changed.';
      errBox.hidden = false;
      return;
    }

    const btn = form.querySelector('[type=submit]') as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    errBox.hidden = true;
    let taxSaved = false;
    try {
      if (Object.keys(patch).length) {
        await api.shopDetails.update(server.sellerId, patch);
        taxSaved = true;
      }
      if (changingBank) await api.shopDetails.saveBank(server.sellerId, { account_holder_name: holderName, ifsc_code: ifsc, account_number: accountNumber });
      toast('Details saved. Upload proof of the new details on Documents.');
      await load();
      ($('[data-action=edit-account]', card) as HTMLButtonElement | null)?.focus();
    } catch (ex) {
      const ae = ex instanceof api.ApiError ? ex : new api.ApiError(500, 'Something went wrong. Try again.');
      // Field errors first: showing them clears every error line in the form, this message included.
      if (ae.fieldErrors) showFieldErrors(form, ae.fieldErrors);
      errBox.textContent = taxSaved ? `PAN and GSTIN were saved, but the bank details weren’t: ${ae.message}` : ae.message;
      errBox.hidden = false;
      if (taxSaved) server = { ...server, pan: pan || null, gstin: gstin || null };
      btn.disabled = false;
      btn.textContent = 'Save details';
    }
  });

  void load();
}

