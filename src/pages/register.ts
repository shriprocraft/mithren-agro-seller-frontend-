// /seller/register — account creation, verification and the 9-step seller application.
// Every step is validated in the browser for quick feedback and again by the
// backend, which is the only place progress and status are recorded.

import type { Page } from '../router.js';
import { navigate } from '../router.js';
import { html, raw, on, $, $$, formValues, type Raw } from '../ui/dom.js';
import { field, textarea, select, icon, callout, showFieldErrors, badge } from '../ui/components.js';
import { toast } from '../ui/overlay.js';
import * as api from '../api.js';
import { fmtDate, fileSize } from '../lib.js';
import {
  STEPS,
  PAYOUT_FREQUENCIES,
  BUSINESS_TYPES,
  GST_STATUSES,
  INDIAN_STATES,
  DOC_KIND_LABEL,
  CERTIFICATION_STATUS_LABEL,
  UPLOAD_LIMITS,
  PAYOUT_DETAILS_REQUIRED,
  kycRules,
  requiredDocuments,
  validateStep,
  validateBank,
  maskAccount,
  normaliseApplicationData,
  type AccountView,
  type ApplicationData,
  type ApplicationDocKind,
  type ApplicationDocument,
  type ApplicationView,
} from '../application.js';

const AUTOSAVE_KEY = (userId: string) => `mithren.register.autosave:${userId}`;
const BANK_FIELDS = new Set(['holderName', 'accountNumber', 'accountNumberConfirm', 'ifsc', 'bankName']);
const bankField = (name: string) => BANK_FIELDS.has(name);

function readAutosave(userId: string): { at: number; data: Record<string, unknown> } | null {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(AUTOSAVE_KEY(userId)) ?? 'null');
    if (!v || typeof v !== 'object') return null;
    const { at, data } = v as { at?: unknown; data?: unknown };
    return typeof at === 'number' && Number.isFinite(at) && data && typeof data === 'object' ? { at, data: data as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}
function writeAutosave(userId: string, data: ApplicationData) {
  try {
    sessionStorage.setItem(AUTOSAVE_KEY(userId), JSON.stringify({ at: Date.now(), data }));
  } catch {
    /* storage full or unavailable: the server save still runs */
  }
}
function clearAutosave(userId: string) {
  try {
    sessionStorage.removeItem(AUTOSAVE_KEY(userId));
  } catch {
    /* ignore */
  }
}

const page: Page = async ({ root, account: initialAccount }) => {
  let account: AccountView | null = initialAccount;
  let view: ApplicationView | null = null;
  let data: ApplicationData;
  let step = 1;
  // When each code expires (from the backend's expiresInSeconds), for the countdown.
  const otpExpiresAt: Partial<Record<'email' | 'phone', number>> = {};
  const expiryFrom = (r: { expiresInSeconds?: number }) =>
    Date.now() + (Number.isFinite(r.expiresInSeconds) && r.expiresInSeconds! > 0 ? r.expiresInSeconds! : 600) * 1000;
  let busy = false;

  if (account) {
    account = await api.auth.refreshVerification(account);
    view = await api.application.get();
    if (!view.editable) return navigate('/seller', true);
    data = view.data;
    const unsaved = readAutosave(account.userId);
    if (unsaved && unsaved.at > Date.parse(view.updatedAt)) data = normaliseApplicationData({ ...(data as unknown as Record<string, unknown>), ...unsaved.data });
    step = account.emailVerified && account.phoneVerified ? Math.max(2, view.currentStep) : 1;
  } else {
    data = normaliseApplicationData({});
  }

  const submitKeyStore = () => `mithren-submit-key:${account?.userId ?? ''}`;
  const submitKey = () => {
    try {
      let k = sessionStorage.getItem(submitKeyStore());
      if (!k) {
        k = crypto.randomUUID();
        sessionStorage.setItem(submitKeyStore(), k);
      }
      return k;
    } catch {
      return crypto.randomUUID();
    }
  };

  const docsOf = (kind: ApplicationDocKind) => (view?.documents ?? []).filter((d) => d.kind === kind);

  // The Super Admin's categories (what each needs), and this seller's documents on the server.
  let categories: api.SellerCategoryView[] = [];
  let serverDocs: api.ServerDocumentView[] = [];
  async function loadCategories() {
    categories = await api.sellerCategories.list().catch(() => categories);
    if (account && api.serverDocuments.available()) serverDocs = await api.serverDocuments.list().catch(() => serverDocs);
  }
  /** The document types the chosen categories need, with the categories that need each. */
  const categoryDocNeeds = (): { kind: 'fssai' | 'fertilizer_licence'; label: string; categories: string[] }[] => {
    const out = new Map<'fssai' | 'fertilizer_licence', { kind: 'fssai' | 'fertilizer_licence'; label: string; categories: string[] }>();
    for (const c of categories) {
      if (!c.required_document || !data.productTypes.includes(c.name)) continue;
      const entry = out.get(c.required_document) ?? { kind: c.required_document, label: c.required_document_label ?? DOC_KIND_LABEL[c.required_document], categories: [] };
      entry.categories.push(c.name);
      out.set(c.required_document, entry);
    }
    return [...out.values()];
  };
  const hasDoc = (kind: ApplicationDocKind) =>
    docsOf(kind).some((d) => d.status !== 'rejected') || serverDocs.some((d) => d.doc_type === api.SERVER_DOC_TYPE[kind] && d.status !== 'rejected');
  /** Step 8 can't finish when every chosen category needs a document and none of them is uploaded. */
  function categoryDocsMissing(): string | undefined {
    const chosen = categories.filter((c) => data.productTypes.includes(c.name));
    if (!chosen.length || chosen.some((c) => !c.required_document)) return undefined;
    const needs = categoryDocNeeds();
    if (needs.some((n) => hasDoc(n.kind))) return undefined;
    return `All the categories you selected require a document (${needs.map((n) => n.label).join(' or ')}). Upload at least one, or select another category in Step 4, so you can start selling once approved.`;
  }

  // ---------- rendering ----------
  const render = () => {
    const furthest = view ? Math.max(view.currentStep, step) : 1;
    root.innerHTML = html`
      <div class="register">
        <header class="register-head">
          <h1>Sell on Mithren Agro</h1>
          <p class="muted">${account ? `Signed in as ${account.email}. Your progress is saved as you go.` : 'Create your seller account, then tell us about your business. It takes about 15 minutes.'}</p>
        </header>
        ${view?.status === 'changes_requested'
          ? callout('warn', 'A reviewer has asked for changes', html`${view.reviewerMessage ?? ''}${view.requestedItems.length ? html`<ul class="requested">${view.requestedItems.map((i) => html`<li>${i}</li>`)}</ul>` : ''}`)
          : ''}
        <nav aria-label="Application progress">
          <p class="sr-only" aria-live="polite">Step ${step} of ${STEPS.length}: ${STEPS[step - 1]!.title}</p>
          <ol class="wizard-steps wizard-9">
            ${STEPS.map((s) => {
              const state = s.n < step ? 'done' : s.n === step ? 'current' : '';
              const reachable = account && s.n !== step && s.n <= furthest && (s.n === 1 || (account.emailVerified && account.phoneVerified));
              const inner = html`<span aria-hidden="true">${s.n < step ? icon('check', 12) : s.n}</span><span class="wl">${s.label}</span>`;
              return html`<li class="${state}" ${s.n === step ? raw('aria-current="step"') : ''}>
                ${reachable ? html`<button type="button" class="step-link" data-goto="${s.n}">${inner}<span class="sr-only"> (go to step)</span></button>` : inner}
              </li>`;
            })}
          </ol>
        </nav>
        <form class="card register-card" novalidate data-role="step">
          <h2 class="card-title">Step ${step} of ${STEPS.length}: ${STEPS[step - 1]!.title}</h2>
          ${body()}
          <p class="form-error" role="alert" hidden></p>
          ${actions()}
        </form>
        ${account ? '' : html`<p class="muted small center">Already have a seller account? <a href="#/seller/sign-in">Sign in</a></p>`}
      </div>`.value;
    ($('form [autofocus]', root) as HTMLElement | null)?.focus();
  };

  const actions = () => {
    if (step === 1 && !account) return html`<div class="wizard-actions"><span></span><button type="submit" class="btn btn-primary">Create account</button></div>`;
    return html`<div class="wizard-actions">
      ${step > 1 ? html`<button type="button" class="btn" data-action="prev">Previous</button>` : html`<span></span>`}
      <div class="row-wrap">
        ${step > 1 ? html`<span class="muted small" data-autosave-status aria-live="polite"></span>` : ''}
        ${step > 1 ? html`<button type="button" class="btn btn-ghost" data-action="save">Save draft</button>` : ''}
        <button type="submit" class="btn btn-primary">${step === 9 ? 'Submit application' : 'Next'}</button>
      </div>
    </div>`;
  };

  const body = (): Raw => {
    switch (step) {
      case 1:
        return account ? stepVerify(account) : stepCreateAccount();
      case 2:
        return stepShop();
      case 3:
        return stepAddress();
      case 4:
        return stepProducts();
      case 5:
        return stepKyc();
      case 6:
        return stepBank();
      case 7:
        return stepPayout();
      case 8:
        return stepOrganic();
      default:
        return stepReview();
    }
  };

  // ---------- Step 1 before the account exists: details with inline email and mobile OTPs ----------
  // Name, email and mobile (never the passwords) and which of them were verified are kept for this
  // browser tab, so an accidental reload doesn't lose them.
  type Channel = 'email' | 'phone';
  const STEP1_KEY = 'mithren.register.step1';
  const normalize = (ch: Channel, value: string) =>
    ch === 'email' ? value.trim().toLowerCase() : (/^(?:\+?91)?([6-9]\d{9})$/.exec(value.replace(/[\s-]/g, ''))?.[1] ?? '');
  const valid = (ch: Channel, value: string) =>
    ch === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) : /^[6-9]\d{9}$/.test(value);
  interface Step1State {
    fullName: string;
    email: string;
    phone: string;
    sentTo: Partial<Record<Channel, string>>;
    verified: Partial<Record<Channel, string>>;
    // Kept with sentTo so a reload still shows the real countdown.
    expiresAt: Partial<Record<Channel, number>>;
  }
  // Saved Step 1 input may be missing, from an older version or edited by hand: keep only well-formed values.
  const step1: Step1State = (() => {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const byChannel = <T,>(v: unknown, ok: (x: unknown) => x is T): Partial<Record<Channel, T>> => {
      const out: Partial<Record<Channel, T>> = {};
      if (v && typeof v === 'object')
        for (const ch of ['email', 'phone'] as const) {
          const x = (v as Record<string, unknown>)[ch];
          if (ok(x)) out[ch] = x;
        }
      return out;
    };
    const isStr = (x: unknown): x is string => typeof x === 'string' && x !== '';
    const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
    let saved: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(STEP1_KEY) ?? '{}');
      if (parsed && typeof parsed === 'object') saved = parsed as Record<string, unknown>;
    } catch {
      /* storage unavailable or unreadable: start empty */
    }
    return {
      fullName: str(saved.fullName),
      email: str(saved.email),
      phone: str(saved.phone),
      sentTo: byChannel(saved.sentTo, isStr),
      verified: byChannel(saved.verified, isStr),
      expiresAt: byChannel(saved.expiresAt, isTime),
    };
  })();
  const saveStep1 = () => {
    try {
      sessionStorage.setItem(STEP1_KEY, JSON.stringify(step1));
    } catch {
      /* storage unavailable: nothing is kept across reloads */
    }
  };
  const isVerified = (ch: Channel) => !!step1.verified[ch] && step1.verified[ch] === normalize(ch, step1[ch]);
  const isSent = (ch: Channel) => !!step1.sentTo[ch] && step1.sentTo[ch] === normalize(ch, step1[ch]) && otpExpiresAt[ch] !== undefined;
  if (!account) Object.assign(otpExpiresAt, step1.expiresAt);
  const shown = (ch: Channel, value: string | undefined) => (ch === 'email' ? value ?? '' : `+91 ${value ?? ''}`);

  const inlinePanel = (ch: Channel) => {
    if (isVerified(ch)) {
      return html`<div class="verify-row verified inline-otp" role="status">${icon('check', 16)} <span><strong>Your OTP verified successfully</strong><span class="muted small block">${ch === 'email' ? 'Email' : 'Mobile number'} · ${shown(ch, step1.verified[ch])}</span></span></div>`;
    }
    if (!isSent(ch)) return '';
    return html`<div class="inline-otp">
      ${field({ name: `${ch}Code`, label: `Enter the 6-digit OTP sent to ${shown(ch, step1.sentTo[ch])}`, placeholder: 'Enter the 6-digit OTP', attrs: 'inputmode="numeric" maxlength="6" autocomplete="one-time-code" pattern="[0-9]*"' })}
      <div class="row-wrap">
        <button type="button" class="btn btn-sm btn-primary" data-inline-verify="${ch}">Verify</button>
        <button type="button" class="btn btn-sm btn-ghost" data-inline-send="${ch}">Resend OTP</button>
      </div>
      <p class="otp-timer small ${remaining(ch) > 0 ? 'muted' : 'error-text'}" data-otp-timer="${ch}" aria-live="off">${timerText(ch)}</p>
    </div>`;
  };

  const contactField = (ch: Channel) => html`
    <div class="otp-contact">
      <div class="field-with-action">
        ${ch === 'email'
          ? field({ name: 'email', label: 'Email', type: 'email', required: true, value: step1.email, placeholder: 'Enter your email address', attrs: 'autocomplete="email" maxlength="120"' })
          : field({ name: 'phone', label: 'Mobile number', type: 'tel', required: true, value: step1.phone, placeholder: 'Enter your 10-digit mobile number', attrs: 'autocomplete="tel" maxlength="16"' })}
        <button type="button" class="btn btn-sm" data-inline-send="${ch}" ${isVerified(ch) ? raw('hidden') : ''}>${isSent(ch) ? 'Resend OTP' : 'Send OTP'}</button>
      </div>
      <div data-inline-panel="${ch}">${inlinePanel(ch)}</div>
    </div>`;

  // Updates just one channel's panel and button, so nothing typed elsewhere on the form is lost.
  const refreshInline = (ch: Channel) => {
    const panel = root.querySelector<HTMLElement>(`[data-inline-panel="${ch}"]`);
    if (panel) panel.innerHTML = html`${inlinePanel(ch)}`.value;
    const button = root.querySelector<HTMLButtonElement>(`.field-with-action [data-inline-send="${ch}"]`);
    if (button) {
      button.hidden = isVerified(ch);
      button.textContent = isSent(ch) ? 'Resend OTP' : 'Send OTP';
    }
  };

  const stepCreateAccount = () => html`
    ${field({ name: 'fullName', label: 'Your full name', required: true, value: step1.fullName, placeholder: 'Enter your full name', attrs: 'autocomplete="name" autofocus maxlength="80"' })}
    ${contactField('email')}
    ${contactField('phone')}
    <div class="row-2">
      ${field({ name: 'password', label: 'Password', type: 'password', reveal: true, required: true, placeholder: 'Create a strong password', hint: 'At least 10 characters, with letters and numbers.', attrs: 'autocomplete="new-password" maxlength="200"' })}
      ${field({ name: 'password2', label: 'Confirm password', type: 'password', reveal: true, required: true, placeholder: 'Re-enter your password', attrs: 'autocomplete="new-password" maxlength="200"' })}
    </div>`;

  // Email and mobile verification look and behave the same: send, enter the 6-digit code with a live
  // "Your OTP expires in MM:SS" countdown, then the same green "Your OTP verified successfully" state.
  const remaining = (channel: 'email' | 'phone') => Math.max(0, Math.ceil(((otpExpiresAt[channel] ?? 0) - Date.now()) / 1000));
  const countdown = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  const timerText = (channel: 'email' | 'phone') => {
    const left = remaining(channel);
    return left > 0 ? `Your OTP expires in ${countdown(left)}` : 'Your OTP has expired. Send a new code.';
  };

  const verifyBlock = (channel: 'email' | 'phone', verified: boolean, target: string) => {
    const label = channel === 'email' ? 'Email' : 'Mobile number';
    if (verified)
      return html`<div class="verify-row verified" role="status">${icon('check', 16)} <span><strong>Your OTP verified successfully</strong><span class="muted small block">${label} · ${target}</span></span></div>`;
    const sent = otpExpiresAt[channel] !== undefined;
    return html`<div class="verify-row">
      <div class="verify-target"><strong>${label}</strong><span class="muted small block">${target}</span></div>
      ${field({ name: `${channel}Code`, label: 'OTP', hint: sent ? `Enter the 6-digit OTP sent to ${target}.` : `Send an OTP to ${target}.`, placeholder: 'Enter the 6-digit OTP', attrs: 'inputmode="numeric" maxlength="6" autocomplete="one-time-code" pattern="[0-9]*"' })}
      <div class="row-wrap">
        <button type="button" class="btn btn-sm btn-primary" data-verify="${channel}" ${sent ? '' : raw('disabled')}>Verify</button>
        <button type="button" class="btn btn-sm btn-ghost" data-send="${channel}" ${verified ? raw('hidden') : ''}>${sent ? 'Resend OTP' : 'Send OTP'}</button>
      </div>
      ${sent ? html`<p class="otp-timer small ${remaining(channel) > 0 ? 'muted' : 'error-text'}" data-otp-timer="${channel}" aria-live="off">${timerText(channel)}</p>` : ''}
    </div>`;
  };

  // One ticker updates every visible countdown each second; it stops when the page is left.
  const ticker = window.setInterval(() => {
    if (!root.isConnected) return window.clearInterval(ticker);
    root.querySelectorAll<HTMLElement>('[data-otp-timer]').forEach((el) => {
      const ch = el.dataset.otpTimer as 'email' | 'phone';
      el.textContent = timerText(ch);
      el.classList.toggle('muted', remaining(ch) > 0);
      el.classList.toggle('error-text', remaining(ch) === 0);
    });
  }, 1000);

  const stepVerify = (a: AccountView) => html`
    <p class="muted">Verify your email and mobile number with the OTPs we send you to continue.</p>
    <div class="stack">
      ${verifyBlock('email', a.emailVerified, a.email)}
      ${verifyBlock('phone', a.phoneVerified, a.phoneMasked)}
    </div>`;

  const stepShop = () => html`
    <p class="muted small">Fields marked <span class="req">*</span> are required.</p>
    ${field({ name: 'shopName', label: 'Shop or store name', value: data.shopName, required: true, placeholder: 'Enter your shop name', attrs: 'maxlength="60" autofocus' })}
    <div class="row-2">
      ${field({ name: 'ownerName', label: 'Owner’s full name', value: data.ownerName, required: true, placeholder: 'Enter the owner’s full name', attrs: 'maxlength="80" autocomplete="name"' })}
      ${field({ name: 'contactName', label: 'Contact person', value: data.contactName, placeholder: 'Enter a contact person, if different', hint: 'Optional. Only if different from the owner.', attrs: 'maxlength="80"' })}
    </div>
    ${field({ name: 'businessEmail', label: 'Business email', type: 'email', value: data.businessEmail, required: true, placeholder: 'Enter your business email address', attrs: 'maxlength="120" autocomplete="email"' })}
    <div class="row-2">
      ${field({ name: 'primaryPhone', label: 'Primary phone', type: 'tel', value: data.primaryPhone, required: true, placeholder: 'Enter your primary phone number', attrs: 'maxlength="16" autocomplete="tel"' })}
      ${field({ name: 'altPhone', label: 'Alternate phone', type: 'tel', value: data.altPhone, placeholder: 'Enter an alternate phone number', hint: 'Optional.', attrs: 'maxlength="16"' })}
    </div>
    ${textarea({ name: 'description', label: 'Business description', value: data.description, required: true, rows: 4, placeholder: 'Describe your business: what you grow or sell, where, and how', hint: 'What you grow or sell, where, and how. At least 30 characters.', attrs: 'maxlength="800"' })}
    ${docSlot('logo', false, 'PNG or JPG, up to 2 MB.')}`;

  const stepAddress = () => html`
    ${field({ name: 'addressLine1', label: 'Building and street', value: data.addressLine1, required: true, placeholder: 'Enter your complete business address', attrs: 'maxlength="120" autocomplete="address-line1" autofocus' })}
    ${field({ name: 'addressLine2', label: 'Area or landmark', value: data.addressLine2, placeholder: 'Enter your area or a nearby landmark', hint: 'Optional.', attrs: 'maxlength="120" autocomplete="address-line2"' })}
    <div class="row-2">
      ${select({ name: 'country', label: 'Country', value: 'India', options: [['India', 'India']], hint: 'Selling is currently available in India only.' })}
      ${select({ name: 'state', label: 'State or union territory', value: data.state, required: true, placeholder: 'Select state or union territory', options: INDIAN_STATES.map((s) => [s, s] as [string, string]) })}
    </div>
    <div class="row-3">
      ${field({ name: 'district', label: 'District', value: data.district, required: true, placeholder: 'Enter your district', attrs: 'maxlength="60"' })}
      ${field({ name: 'city', label: 'City, town or village', value: data.city, required: true, placeholder: 'Enter your city, town or village', attrs: 'maxlength="60" autocomplete="address-level2"' })}
      ${field({ name: 'pincode', label: 'PIN code', value: data.pincode, required: true, placeholder: 'Enter your 6-digit PIN code', attrs: 'inputmode="numeric" maxlength="6" autocomplete="postal-code"' })}
    </div>`;

  const stepProducts = () => html`
    <fieldset class="field" id="f_productTypes" tabindex="-1">
      <legend>Product types and categories<span class="req" aria-hidden="true"> *</span></legend>
      <div class="chip-row">${categories.map((c) => html`<label class="chip"><input type="checkbox" name="productTypes" value="${c.name}" ${data.productTypes.includes(c.name) ? raw('checked') : ''}/><span>${c.name}</span></label>`)}</div>
      ${categories.length ? '' : html`<p class="hint">Categories couldn’t be loaded. Check your internet connection and reload this page.</p>`}
      <p class="field-error" id="f_productTypes_err" hidden></p>
      ${categories.some((c) => c.required_document)
        ? html`<p class="hint">${categories
            .filter((c) => c.required_document)
            .map((c) => `${c.name}: ${c.required_document_label}`)
            .join(' · ')} required. You can upload these in Step 8 (Documents) or later; these categories are activated once the document is verified.</p>`
        : ''}
    </fieldset>
    <h3 class="sub-title">Pickup location</h3>
    <label class="check-row"><input type="checkbox" name="pickupSameAsBusiness" ${data.pickupSameAsBusiness ? raw('checked') : ''}/> <span>Orders are picked up from my business address</span></label>
    <div id="pickup-wrap" ${data.pickupSameAsBusiness ? raw('hidden') : ''}>
      ${textarea({ name: 'pickupAddress', label: 'Pickup address', value: data.pickupAddress, required: true, rows: 2, placeholder: 'Enter the address where orders are collected', hint: 'Where the delivery partner collects orders, e.g. your packhouse.', attrs: 'maxlength="240"' })}
      ${field({ name: 'pickupPincode', label: 'Pickup PIN code', value: data.pickupPincode, required: true, placeholder: 'Enter the pickup PIN code', attrs: 'inputmode="numeric" maxlength="6"' })}
    </div>`;

  const stepKyc = () => {
    const r = kycRules(data);
    const needed = requiredDocuments(data);
    return html`
      <div class="row-2">
        ${select({ name: 'businessType', label: 'Business type and legal structure', value: data.businessType, required: true, placeholder: 'Choose business type', options: BUSINESS_TYPES })}
        ${select({ name: 'gstStatus', label: 'GST registration status', value: data.gstStatus, required: true, placeholder: 'Select GST registration status', options: GST_STATUSES })}
      </div>
      <div id="kyc-conditional">
        ${field({ name: 'pan', label: 'PAN', value: data.pan, required: r.panRequired, hint: r.panRequired ? 'Required for your business type or GST registration.' : 'Optional for individual farmers who aren’t GST-registered.', placeholder: r.panRequired ? 'Enter your PAN, e.g. ABCDE1234F' : 'Enter your PAN if applicable', attrs: 'maxlength="10" autocapitalize="characters"' })}
        ${r.gstinRequired ? field({ name: 'gstin', label: 'GSTIN', value: data.gstin, required: true, placeholder: 'Enter your GSTIN, e.g. 27ABCDE1234F1Z5', attrs: 'maxlength="15" autocapitalize="characters"' }) : ''}
        ${r.registrationRequired ? field({ name: 'registrationNumber', label: r.registrationLabel, value: data.registrationNumber, required: true, placeholder: `Enter your ${r.registrationLabel.toLowerCase()}`, attrs: 'maxlength="40" autocapitalize="characters"' }) : ''}
      </div>
      ${callout('info', 'Requirements depend on your business', 'We only ask for the tax and registration details that apply to your business type and GST status. Our team will tell you if anything else is needed.')}
      <h3 class="sub-title">Documents</h3>
      <p class="muted small">PDF, JPG or PNG, up to 5 MB each. Files are stored privately and seen only by you and authorised reviewers.</p>
      <div class="doc-slots">
        ${(['address_proof', 'pan', 'gst', 'business_registration'] as ApplicationDocKind[]).filter((k) => needed.includes(k) || docsOf(k).length).map((k) => docSlot(k, needed.includes(k)))}
        ${docSlot('additional', false, 'Upload any extra documents a reviewer asked for.')}
      </div>`;
  };

  const stepBank = () => html`
    <p class="muted">${PAYOUT_DETAILS_REQUIRED ? 'Add the bank account where you want to receive your payments. It is required before approval.' : 'Add your bank account now or later.'}</p>
    ${view?.bank
      ? html`<div class="bank-saved" id="f_bank" tabindex="-1">
          ${icon('shield', 18)}
          <div><strong>${view.bank.holderName}</strong><span class="block mono">${maskAccount(view.bank.last4)}</span><span class="muted small block">${view.bank.ifsc}${view.bank.bankName ? ` · ${view.bank.bankName}` : ''} · saved ${fmtDate(view.bank.updatedAt)}</span></div>
          <button type="button" class="btn btn-sm" data-action="edit-bank">Replace</button>
        </div>`
      : ''}
    <div id="bank-form" ${view?.bank ? raw('hidden') : ''}>
      ${view?.bank ? '' : html`<div id="f_bank" tabindex="-1"><p class="field-error" id="f_bank_err" hidden></p></div>`}
      ${field({ name: 'holderName', label: 'Account holder name', required: true, placeholder: 'Enter the account holder’s name', hint: 'As it appears in your bank records.', attrs: 'maxlength="100" autocomplete="off"' })}
      <div class="row-2">
        ${field({ name: 'accountNumber', label: 'Bank account number', type: 'password', required: true, placeholder: 'Enter your bank account number', attrs: 'inputmode="numeric" maxlength="18" autocomplete="off"' })}
        ${field({ name: 'accountNumberConfirm', label: 'Re-enter account number', type: 'password', required: true, placeholder: 'Re-enter your bank account number', attrs: 'inputmode="numeric" maxlength="18" autocomplete="off"' })}
      </div>
      <div class="row-2">
        ${field({ name: 'ifsc', label: 'IFSC', required: true, placeholder: 'Enter your bank IFSC code, e.g. HDFC0001234', attrs: 'maxlength="11" autocapitalize="characters" autocomplete="off"' })}
        ${field({ name: 'bankName', label: 'Bank name', placeholder: 'Enter your bank name', hint: 'Optional.', attrs: 'maxlength="80" autocomplete="off"' })}
      </div>
      <div class="row-wrap"><button type="button" class="btn btn-primary btn-sm" data-action="save-bank">Save bank details</button></div>
    </div>
    <p class="muted small">${icon('shield', 13)} Sent over an encrypted connection and stored encrypted. Only the last 4 digits are ever shown. We never ask for card PINs, banking passwords or OTPs.</p>`;

  const stepPayout = () => html`
    <h3 class="sub-title">Payout account</h3>
    ${view?.bank
      ? html`<div class="bank-saved" id="f_bank" tabindex="-1">
          ${icon('shield', 18)}
          <div><strong>${view.bank.holderName}</strong><span class="block mono">${maskAccount(view.bank.last4)}</span><span class="muted small block">${view.bank.ifsc}${view.bank.bankName ? ` · ${view.bank.bankName}` : ''}</span></div>
          <button type="button" class="btn btn-sm" data-goto="6">Change</button>
        </div>`
      : html`<div id="f_bank" tabindex="-1"><p class="muted">No bank account added yet. <button type="button" class="link-btn" data-goto="6">Add it in Step 6</button>.</p><p class="field-error" id="f_bank_err" hidden></p></div>`}
    <p class="muted small">Your payments are settled by bank transfer to this account. To change this bank account later, go to Store settings.</p>
    <h3 class="sub-title">Payout frequency</h3>
    <fieldset class="field" id="f_payoutFrequency" tabindex="-1">
      <legend>How often do you want to be paid?<span class="req" aria-hidden="true"> *</span></legend>
      <div class="radio-stack">
        ${PAYOUT_FREQUENCIES.map(([value, label, help]) => html`<label class="radio-card"><input type="radio" name="payoutFrequency" value="${value}" ${data.payoutFrequency === value ? raw('checked') : ''}/><span><strong>${label}</strong><span class="muted small">${help}</span></span></label>`)}
      </div>
      <p class="field-error" id="f_payoutFrequency_err" hidden></p>
    </fieldset>
    <h3 class="sub-title">Bank proof</h3>
    <p class="muted small">The name on your bank proof must match the account holder name. Our team checks your bank proof before your first payout.</p>
    ${docSlot('bank_proof', PAYOUT_DETAILS_REQUIRED, 'Upload one of these showing your name, account number and IFSC: a cancelled cheque, a bank statement or your passbook’s first page. PDF, JPG or PNG, up to 5 MB.')}`;

  const categoryDocBlock = (need: { kind: 'fssai' | 'fertilizer_licence'; label: string; categories: string[] }) => {
    const onServer = serverDocs.find((d) => d.doc_type === need.kind);
    const state = onServer
      ? onServer.status === 'verified'
        ? badge('Verified', 'green')
        : onServer.status === 'rejected'
          ? badge('Rejected', 'red')
          : badge('Waiting for review', 'amber')
      : '';
    return html`<div class="cat-doc">
      <p><strong>${need.label}</strong> ${state} <span class="muted small block">Required to sell ${need.categories.join(', ')}. Optional for now: ${need.categories.length > 1 ? 'these categories are' : 'this category is'} activated once Mithren Agro verifies this document.</span></p>
      ${onServer?.status === 'rejected' && onServer.review_note ? html`<p class="small error-text">${onServer.review_note}</p>` : ''}
      <div class="row-2">
        ${field({ name: `docnum_${need.kind}`, label: need.kind === 'fssai' ? 'FSSAI number' : 'Licence number', value: onServer?.doc_number ?? '', required: need.kind === 'fssai', placeholder: need.kind === 'fssai' ? 'Enter the 14-digit FSSAI number' : 'Enter the licence number', attrs: need.kind === 'fssai' ? 'inputmode="numeric" maxlength="17"' : 'maxlength="60"' })}
        ${field({ name: `docexp_${need.kind}`, label: 'Valid until', type: 'date', value: onServer?.expires_on ?? '', required: true, hint: 'The expiry date on the document.' })}
      </div>
      ${docSlot(need.kind, false, 'Enter the number and date above, then upload the document: PDF, JPG or PNG, up to 5 MB.')}
    </div>`;
  };

  const stepOrganic = () => {
    const status = view?.organic.status ?? 'not_submitted';
    const needs = categoryDocNeeds();
    return html`
      ${needs.length
        ? html`<h3 class="sub-title">Documents for your categories</h3>
            <div class="field" id="f_categoryDocs" tabindex="-1">${needs.map(categoryDocBlock)}<p class="field-error" id="f_categoryDocs_err" hidden></p></div>
            <h3 class="sub-title">Organic</h3>`
        : ''}
      <fieldset class="field" id="f_claimsOrganic" tabindex="-1">
        <legend>Do you sell organic products with an organic document?<span class="req" aria-hidden="true"> *</span></legend>
        <div class="radio-stack">
          <label class="radio-card"><input type="radio" name="claimsOrganic" value="no" ${data.claimsOrganic === false ? raw('checked') : ''}/><span><strong>No</strong><span class="muted small">My products are sold without an organic label. That’s fine: an organic document isn’t required to sell.</span></span></label>
          <label class="radio-card"><input type="radio" name="claimsOrganic" value="yes" ${data.claimsOrganic ? raw('checked') : ''}/><span><strong>Yes, organic with a document</strong><span class="muted small">Upload your organic document. It stays unverified until a reviewer checks it.</span></span></label>
        </div>
        <p class="field-error" id="f_claimsOrganic_err" hidden></p>
      </fieldset>
      <div id="organic-wrap" ${data.claimsOrganic ? '' : raw('hidden')}>
        <p class="cert-status">Organic document status: ${certBadge(status)}</p>
        ${field({ name: 'certBody', label: 'Issuing organisation', value: data.certBody, required: true, placeholder: 'Enter who issued it, e.g. an APEDA-accredited agency or PGS-India', attrs: 'maxlength="120"' })}
        ${field({ name: 'certNumber', label: 'Document number', value: data.certNumber, placeholder: 'Enter the document number', hint: 'If your document has one.', attrs: 'maxlength="60"' })}
        <div class="row-2">
          ${field({ name: 'certIssueDate', label: 'Issue date', type: 'date', value: data.certIssueDate, hint: 'If available. Use the date picker.' })}
          ${field({ name: 'certExpiryDate', label: 'Expiry date', type: 'date', value: data.certExpiryDate, hint: 'If available. Use the date picker.' })}
        </div>
        <div class="doc-slots">
          ${docSlot('organic_cert', true, 'Upload your organic document: PDF, JPG or PNG, up to 5 MB.')}
          ${docSlot('organic_evidence', false, 'Optional: inspection reports, farm photos or supplier documents.')}
        </div>
      </div>`;
  };

  const certBadge = (s: keyof typeof CERTIFICATION_STATUS_LABEL) =>
    badge(CERTIFICATION_STATUS_LABEL[s], s === 'verified' ? 'green' : s === 'submitted' ? 'amber' : s === 'not_submitted' ? 'neutral' : 'red');

  const stepReview = () => {
    const d = data;
    const row = (label: string, value: string) => html`<div><dt>${label}</dt><dd>${value || '—'}</dd></div>`;
    const section = (n: number, title: string, rows: Raw) => html`<section class="review-block"><div class="card-head"><h3 class="sub-title">${title}</h3><button type="button" class="link-btn" data-goto="${n}">Edit</button></div><dl class="kv">${rows}</dl></section>`;
    const docs = view?.documents ?? [];
    const needed = requiredDocuments(d);
    return html`
      ${section(2, 'Shop and owner', html`${row('Shop name', d.shopName)}${row('Owner', d.ownerName)}${row('Contact person', d.contactName)}${row('Business email', d.businessEmail)}${row('Phone', [d.primaryPhone, d.altPhone].filter(Boolean).join(', '))}${row('Description', d.description)}`)}
      ${section(3, 'Business address', html`${row('Address', [d.addressLine1, d.addressLine2, d.city, d.district, d.state, d.pincode, d.country].filter(Boolean).join(', '))}`)}
      ${section(4, 'Products and pickup', html`${row('Categories', d.productTypes.join(', '))}${row('Pickup', d.pickupSameAsBusiness ? 'Business address' : `${d.pickupAddress}, ${d.pickupPincode}`)}`)}
      ${section(5, 'Business and KYC', html`${row('Business type', BUSINESS_TYPES.find((b) => b[0] === d.businessType)?.[1] ?? '')}${row('GST', GST_STATUSES.find((g) => g[0] === d.gstStatus)?.[1] ?? '')}${row('GSTIN', d.gstin)}${row('PAN', d.pan ? `${d.pan.slice(0, 2)}•••••${d.pan.slice(-3)}` : '')}${row(kycRules(d).registrationLabel, d.registrationNumber)}`)}
      ${section(6, 'Bank details', html`${row('Account', view?.bank ? `${view.bank.holderName} · ${maskAccount(view.bank.last4)} · ${view.bank.ifsc}` : 'Not added')}`)}
      ${section(7, 'Payout', html`${row('Payout frequency', PAYOUT_FREQUENCIES.find((f) => f[0] === d.payoutFrequency)?.[1] ?? '')}${row('Bank proof', hasDoc('bank_proof') ? 'Uploaded' : 'Not uploaded')}`)}
      ${section(8, 'Documents', html`${categoryDocNeeds().map((n) => row(n.label, hasDoc(n.kind) ? `Uploaded for ${n.categories.join(', ')}` : `Not uploaded — ${n.categories.join(', ')} will be activated once it is uploaded and verified`))}${row('Organic', d.claimsOrganic ? `Yes — ${d.certBody}${d.certNumber ? `, ${d.certNumber}` : ''}` : 'No organic claim')}${d.claimsOrganic ? row('Status', 'Unverified until a reviewer checks your organic document') : ''}`)}
      <section class="review-block">
        <h3 class="sub-title">Documents</h3>
        <ul class="doc-check">
          ${needed.map((k) => {
            const has = docs.some((x) => x.kind === k && x.status !== 'rejected');
            return html`<li class="${has ? 'ok' : 'missing'}">${icon(has ? 'check' : 'alert', 15)} ${DOC_KIND_LABEL[k]} ${has ? '' : html`<span class="error-text small">— missing</span>`}</li>`;
          })}
        </ul>
      </section>
      <div class="field" id="f_consent" tabindex="-1">
        <label class="check-row"><input type="checkbox" name="consent" /> <span>I confirm that the information I have given is correct, and that any organic claim is true and backed by a valid document.</span></label>
        <p class="field-error" id="f_consent_err" hidden></p>
      </div>
      <div class="field" id="f_agreeTerms" tabindex="-1">
        <label class="check-row"><input type="checkbox" name="agreeTerms" /> <span>I have read and agree to the <a href="#/seller/terms" target="_blank" rel="noopener">Seller Terms and Conditions<span class="sr-only"> (opens in a new tab)</span></a> and the <a href="#/seller/privacy" target="_blank" rel="noopener">Privacy Policy<span class="sr-only"> (opens in a new tab)</span></a>.</span></label>
        <p class="field-error" id="f_agreeTerms_err" hidden></p>
      </div>`;
  };

  function docSlot(kind: ApplicationDocKind, required: boolean, help?: string): Raw {
    const current = docsOf(kind);
    const many = kind === 'additional' || kind === 'organic_evidence';
    const accept = kind === 'logo' ? '.png,.jpg,.jpeg,image/png,image/jpeg' : '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
    return html`<div class="doc-slot field" id="f_doc_${kind}" tabindex="-1">
      <div class="doc-slot-head">
        <strong>${DOC_KIND_LABEL[kind]}${required ? html`<span class="req" aria-hidden="true"> *</span>` : html` <span class="muted small">(optional)</span>`}</strong>
        <label class="btn btn-sm upload-btn">${icon('upload', 14)} ${current.length && !many ? 'Replace' : 'Upload'}<input type="file" class="sr-only" data-upload="${kind}" accept="${accept}" aria-label="Upload ${DOC_KIND_LABEL[kind]}" /></label>
      </div>
      ${help ? html`<p class="hint">${help}</p>` : ''}
      ${current.map((d) => docLine(d))}
      <p class="field-error" id="f_doc_${kind}_err" hidden></p>
    </div>`;
  }

  function docLine(d: ApplicationDocument) {
    const url = api.application.fileUrl(d.id);
    return html`<div class="doc-line">
      ${icon('documents', 16)}
      <span class="doc-name">${url ? html`<a href="${url}" target="_blank" rel="noopener">${d.fileName}</a>` : d.fileName} <span class="muted small">· ${fileSize(d.sizeBytes)}</span></span>
      ${d.status === 'verified' ? badge('Verified', 'green') : d.status === 'rejected' ? badge('Rejected', 'red') : badge('Unverified', 'neutral')}
      ${d.reviewerNote ? html`<span class="small error-text block">${d.reviewerNote}</span>` : ''}
    </div>`;
  }

  // ---------- reading the form ----------
  const form = () => $('form[data-role=step]', root) as HTMLFormElement;
  function collect() {
    const f = formValues(form());
    const has = (n: string) => form().querySelector(`[name="${n}"]`) !== null;
    const next: Record<string, unknown> = { ...data };
    for (const k of ['shopName', 'ownerName', 'contactName', 'businessEmail', 'primaryPhone', 'altPhone', 'description', 'addressLine1', 'addressLine2', 'state', 'district', 'city', 'pincode', 'pickupAddress', 'pickupPincode', 'businessType', 'gstStatus', 'gstin', 'pan', 'registrationNumber', 'certBody', 'certNumber', 'certIssueDate', 'certExpiryDate'])
      if (has(k)) next[k] = f[k] ?? '';
    if (has('productTypes')) next.productTypes = $$<HTMLInputElement>('[name=productTypes]:checked', form()).map((c) => c.value);
    if (has('pickupSameAsBusiness')) next.pickupSameAsBusiness = !!form().querySelector<HTMLInputElement>('[name=pickupSameAsBusiness]')?.checked;
    if (has('payoutFrequency')) next.payoutFrequency = form().querySelector<HTMLInputElement>('[name=payoutFrequency]:checked')?.value ?? '';
    if (has('claimsOrganic')) {
      const v = form().querySelector<HTMLInputElement>('[name=claimsOrganic]:checked')?.value;
      next.claimsOrganic = v === 'yes' ? true : v === 'no' ? false : null;
    }
    data = normaliseApplicationData(next);
  }

  const showError = (message: string, errors?: Record<string, string>) => {
    const box = $('.form-error', root)!;
    box.textContent = message;
    box.hidden = false;
    if (errors) showFieldErrors(form(), errors);
  };

  const ctxFor = () => ({
    documentKinds: (view?.documents ?? []).filter((d) => d.status !== 'rejected').map((d) => d.kind),
    bankProvided: !!view?.bank,
    emailVerified: !!account?.emailVerified,
    phoneVerified: !!account?.phoneVerified,
    categoryDocsMissing: step === 8 ? categoryDocsMissing() : undefined,
  });

  async function guarded(btn: HTMLButtonElement | null, label: string, fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    const original = btn?.textContent ?? '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = label;
    }
    try {
      await fn();
    } catch (e) {
      const ae = e as api.ApiError;
      const step0 = Number(ae.fieldErrors?._step);
      if (step0 && step0 !== step) {
        step = step0;
        render();
      }
      showError(ae.message, ae.fieldErrors);
    } finally {
      busy = false;
      if (btn?.isConnected) {
        btn.disabled = false;
        btn.textContent = original;
      }
    }
  }

  // Steps 2, 3, 5 and 6 are also recorded in the FastAPI seller onboarding API: Step 2 creates the
  // seller (POST) and returns its seller_id; the address and KYC steps add their fields (PATCH) and
  // Step 6 saves the payout account.
  const step2Fields = (): api.ShopDetailsStep2 => ({ shop_name: data.shopName, owner_name: data.ownerName, email: data.businessEmail, phone: data.primaryPhone });
  const isNotFound = (e: unknown) => (e as api.ApiError).status === 404;

  /** Creates the seller from Step 2's data and remembers its id. */
  async function createSeller(a: AccountView): Promise<string> {
    const created = await api.shopDetails.create(step2Fields());
    api.shopDetails.rememberSellerId(a.email, created.seller_id);
    api.sellerSession.setShopName(created.shop_name);
    return created.seller_id;
  }

  /** Runs fn with the seller's id, creating the seller first if it is unknown or no longer exists. */
  async function withSeller<T>(a: AccountView, fn: (sellerId: string) => Promise<T>): Promise<T> {
    const saved = api.shopDetails.savedSellerId(a.email);
    if (saved) {
      try {
        return await fn(saved);
      } catch (e) {
        if (!isNotFound(e)) throw e;
      }
    }
    return fn(await createSeller(a));
  }

  async function syncShopDetails(a: AccountView) {
    if (step === 2) {
      if (!api.shopDetails.savedSellerId(a.email)) return void (await createSeller(a));
      return void (await withSeller(a, (id) => api.shopDetails.update(id, step2Fields())));
    }
    const patch: api.ShopDetailsPatch | null =
      step === 3
        ? { address_line1: data.addressLine1, city: data.city, state: data.state || undefined, pincode: data.pincode }
        : step === 4
          ? // Where delivery partners collect orders: pickups are routed to partners covering this pincode.
            data.pickupSameAsBusiness
            ? { pickup_pincode: data.pincode || null }
            : { pickup_address: data.pickupAddress || null, pickup_pincode: data.pickupPincode || null }
          : step === 5
            ? { pan_number: data.pan || null, gstin: data.gstin || null }
            : null;
    if (patch) await withSeller(a, (id) => api.shopDetails.update(id, patch));
    if (step === 4 && categories.length && api.sellerSession.isSignedIn()) {
      // The categories this seller sells in, by the Super Admin's slugs.
      const slugs = categories.filter((c) => data.productTypes.includes(c.name)).map((c) => c.slug);
      categories = await api.sellerCategories.save(slugs).catch((e: api.ApiError) => {
        if (e.status === 422) throw e;
        return categories; // saved again next time; the backend isn't required for the application
      });
    }
  }

  async function goTo(target: number, validate: boolean) {
    if (!account) return;
    if (step >= 2) {
      collect();
      if (validate) {
        const errors = validateStep(step, data, ctxFor());
        if (Object.keys(errors).length) return showError('Please fix the highlighted fields.', errors);
        await syncShopDetails(account);
      }
      view = await api.application.saveDraft(data, target, validate ? step : null);
      data = view.data;
      autosaveDone();
    } else if (validate) {
      const errors = validateStep(1, data, ctxFor());
      if (Object.keys(errors).length) return showError('Verify your email and mobile number to continue.', errors);
      view = await api.application.saveDraft(data, target, 1);
    }
    step = target;
    if (step >= 4) await loadCategories();
    render();
    window.scrollTo(0, 0);
  }

  // ---------- autosave (Steps 2–8) ----------
  // Every edit is copied to this tab at once (so even an instant reload keeps it) and saved to the
  // server a moment after typing stops. Bank details are not part of `data` and keep their own Save.
  let autosaveTimer: number | undefined;
  let editsSinceSave = 0;
  const autosaveStatus = (text: string) => {
    const el = root.querySelector<HTMLElement>('[data-autosave-status]');
    if (el) el.textContent = text;
  };
  function scheduleAutosave() {
    if (!account || step < 2) return;
    collect();
    writeAutosave(account.userId, data);
    editsSinceSave++;
    autosaveStatus('Saving…');
    window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(() => void flushAutosave(), 1000);
  }
  async function flushAutosave() {
    window.clearTimeout(autosaveTimer);
    if (!account || step < 2 || !editsSinceSave) return;
    if (busy) return void (autosaveTimer = window.setTimeout(() => void flushAutosave(), 1000));
    const edits = editsSinceSave;
    try {
      view = await api.application.saveDraft(data, Math.max(step, view?.currentStep ?? step), null);
      editsSinceSave -= edits;
      if (!editsSinceSave) {
        clearAutosave(account.userId);
        autosaveStatus('All changes saved');
      }
    } catch {
      autosaveStatus('Not saved yet — retrying…');
      autosaveTimer = window.setTimeout(() => void flushAutosave(), 5000);
    }
  }
  /** Next/Previous/Save draft just saved everything: nothing is left for autosave. */
  function autosaveDone() {
    window.clearTimeout(autosaveTimer);
    editsSinceSave = 0;
    if (account) clearAutosave(account.userId);
  }

  if (account && step >= 4) await loadCategories();
  render();
  if (account && step >= 2 && readAutosave(account.userId)) {
    // Restored from this tab after a reload: put it on the server too.
    editsSinceSave = 1;
    autosaveStatus('Restored your unsaved changes');
    void flushAutosave();
  }
  if (account && step === 1) void autoSendCodes();

  async function autoSendCodes() {
    if (!api.PREVIEW_DEMO || !account) return; // the server sends codes at sign-up
    for (const ch of ['email', 'phone'] as const) {
      if ((ch === 'email' && account.emailVerified) || (ch === 'phone' && account.phoneVerified)) continue;
      try {
        const r = await api.auth.sendCode(ch);
        otpExpiresAt[ch] = expiryFrom(r);
      } catch {
        /* the seller can request again */
      }
    }
    render();
  }

  // ---------- events ----------
  on(root, 'submit', 'form[data-role=step]', async (e) => {
    e.preventDefault();
    const btn = form().querySelector<HTMLButtonElement>('[type=submit]');
    if (!account) {
      const f = formValues(form());
      const errors: Record<string, string> = {};
      if ((f.fullName ?? '').trim().length < 2) errors.fullName = 'Enter your full name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test((f.email ?? '').trim())) errors.email = 'Enter a valid email address.';
      if (!/^(?:\+?91)?[6-9]\d{9}$/.test((f.phone ?? '').replace(/[\s-]/g, ''))) errors.phone = 'Enter a 10-digit Indian mobile number.';
      const pw = f.password ?? '';
      if (pw.length < 10) errors.password = 'Use at least 10 characters.';
      else if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) errors.password = 'Use both letters and numbers.';
      else if (pw !== f.password2) errors.password2 = 'Passwords don’t match.';
      if (!errors.email && !isVerified('email')) errors.email = 'Verify your email with the OTP first.';
      if (!errors.phone && !isVerified('phone')) errors.phone = 'Verify your mobile number with the OTP first.';
      if (Object.keys(errors).length) return showError('Please fix the highlighted fields.', errors);
      return guarded(btn, 'Creating account…', async () => {
        account = await api.auth.signUp({ fullName: f.fullName!.trim(), email: f.email!.trim(), phone: f.phone!.trim(), password: pw });
        // Both were verified inline above, so the new account starts verified.
        await api.auth.markVerified('email');
        account = await api.auth.markVerified('phone');
        try {
          sessionStorage.removeItem(STEP1_KEY);
        } catch {
          /* ignore */
        }
        toast('Account created. Your email and mobile number are verified.');
        // Re-render the whole portal so the header reflects the signed-in account.
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
    }
    if (step === 9) {
      const ticked = (name: string) => !!form().querySelector<HTMLInputElement>(`[name=${name}]`)?.checked;
      const unticked: Record<string, string> = {};
      if (!ticked('consent')) unticked.consent = 'Please confirm that your information is correct.';
      if (!ticked('agreeTerms')) unticked.agreeTerms = 'Please agree to the Seller Terms and Conditions and the Privacy Policy.';
      if (Object.keys(unticked).length) return showError('Please tick the boxes above to submit.', unticked);
      return guarded(btn, 'Submitting…', async () => {
        view = await api.application.submit(submitKey());
        try {
          sessionStorage.removeItem(submitKeyStore());
        } catch {
          /* ignore */
        }
        toast(`Application submitted. Reference ${view.referenceId}`);
        navigate('/seller');
      });
    }
    return guarded(btn, 'Saving…', () => goTo(step + 1, true));
  });

  on(root, 'click', '[data-action=prev]', (_e, el) => void guarded(el as HTMLButtonElement, 'Saving…', () => goTo(step - 1, false)));
  on(root, 'click', '[data-action=save]', (_e, el) =>
    void guarded(el as HTMLButtonElement, 'Saving…', async () => {
      collect();
      view = await api.application.saveDraft(data, Math.max(step, view?.currentStep ?? step), null);
      autosaveDone();
      autosaveStatus('All changes saved');
      toast('Draft saved');
    }),
  );
  on(root, 'click', '[data-goto]', (_e, el) => void guarded(null, '', () => goTo(Number(el.dataset.goto), false)));

  on(root, 'input', 'form[data-role=step] input:not([type=file]), form[data-role=step] textarea', (_e, el) => {
    if (!bankField((el as HTMLInputElement).name)) scheduleAutosave();
  });
  on(root, 'change', 'form[data-role=step] select, form[data-role=step] input[type=checkbox], form[data-role=step] input[type=radio]', () => scheduleAutosave());
  window.addEventListener('pagehide', () => void flushAutosave(), { once: true });

  // Step 1 inputs are remembered as they're typed; changing the email or mobile number after sending
  // or verifying an OTP means verifying the new one.
  on(root, 'input', 'form[data-role=step] input', (_e, el) => {
    if (account) return;
    const input = el as HTMLInputElement;
    if (input.name === 'fullName' || input.name === 'email' || input.name === 'phone') {
      step1[input.name] = input.value;
      saveStep1();
      if (input.name === 'email' || input.name === 'phone') refreshInline(input.name);
    }
  });
  // guarded() puts the button's old label back when it finishes, so the labels are refreshed after it.
  on(root, 'click', '[data-inline-send]', (_e, el) =>
    void guarded(el as HTMLButtonElement, 'Sending…', async () => {
      const ch = el.dataset.inlineSend as Channel;
      const value = normalize(ch, step1[ch]);
      if (!valid(ch, value)) {
        const message = ch === 'email' ? 'Enter a valid email address.' : 'Enter a 10-digit Indian mobile number.';
        return showError(message, { [ch]: message });
      }
      const r = await api.auth.sendCodeTo(ch, value);
      step1.sentTo[ch] = value;
      delete step1.verified[ch];
      otpExpiresAt[ch] = step1.expiresAt[ch] = expiryFrom(r);
      saveStep1();
      refreshInline(ch);
      root.querySelector<HTMLInputElement>(`#f_${ch}Code`)?.focus();
      toast(`OTP sent to your ${ch === 'email' ? 'email' : 'mobile number'}`);
    }).then(() => refreshInline(el.dataset.inlineSend as Channel)),
  );
  // The panel is redrawn only when the code is right: redrawing after a wrong one would wipe its error message.
  on(root, 'click', '[data-inline-verify]', (_e, el) =>
    void guarded(el as HTMLButtonElement, 'Checking…', async () => {
      const ch = el.dataset.inlineVerify as Channel;
      const code = ($(`#f_${ch}Code`, root) as HTMLInputElement).value.trim();
      if (!/^\d{6}$/.test(code)) return showError('Enter the 6-digit OTP.', { [`${ch}Code`]: 'Enter the 6-digit OTP.' });
      if (remaining(ch) === 0) return showError('This OTP has expired. Send a new one.', { [`${ch}Code`]: 'This OTP has expired. Send a new one.' });
      await api.auth.verifyCodeFor(ch, step1.sentTo[ch]!, code);
      step1.verified[ch] = step1.sentTo[ch];
      delete otpExpiresAt[ch];
      delete step1.expiresAt[ch];
      saveStep1();
      refreshInline(ch);
      $('.form-error', root)!.hidden = true;
      toast('Your OTP verified successfully');
    }),
  );

  on(root, 'click', '[data-send]', (_e, el) =>
    void guarded(el as HTMLButtonElement, 'Sending…', async () => {
      const ch = el.dataset.send as 'email' | 'phone';
      if (account && (ch === 'email' ? account.emailVerified : account.phoneVerified)) {
        toast('This channel is already verified.');
        return;
      }
      const r = await api.auth.sendCode(ch);
      otpExpiresAt[ch] = expiryFrom(r);
      render();
      toast(`OTP sent to your ${ch === 'email' ? 'email' : 'mobile number'}`);
    }),
  );
  on(root, 'click', '[data-verify]', (_e, el) =>
    void guarded(el as HTMLButtonElement, 'Checking…', async () => {
      const ch = el.dataset.verify as 'email' | 'phone';
      const code = ($(`#f_${ch}Code`, root) as HTMLInputElement).value.trim();
      if (!/^\d{6}$/.test(code)) return showError('Enter the 6-digit code.', { [`${ch}Code`]: 'Enter the 6-digit code.' });
      if (remaining(ch) === 0) return showError('This OTP has expired. Send a new one.', { [`${ch}Code`]: 'This OTP has expired. Send a new one.' });
      account = await api.auth.verifyCode(ch, code);
      delete otpExpiresAt[ch];
      render();
      toast('Your OTP verified successfully');
    }),
  );

  on(root, 'change', '[data-upload]', (_e, el) => {
    const input = el as HTMLInputElement;
    const file = input.files?.[0];
    const kind = input.dataset.upload as ApplicationDocKind;
    if (!file) return;
    const isLogo = kind === 'logo';
    const types = isLogo ? UPLOAD_LIMITS.logoTypes : UPLOAD_LIMITS.documentTypes;
    const max = isLogo ? UPLOAD_LIMITS.logoMaxBytes : UPLOAD_LIMITS.maxBytes;
    if (!types.includes(file.type)) return showError('That file type isn’t accepted.', { [`doc_${kind}`]: isLogo ? 'Logos must be PNG or JPG images.' : 'Upload a PDF, JPG or PNG file.' });
    if (file.size > max) return showError('That file is too large.', { [`doc_${kind}`]: `Files must be ${max / 1048576} MB or smaller.` });
    let extra: Record<string, string> | undefined;
    if (kind === 'fssai' || kind === 'fertilizer_licence') {
      const number = (root.querySelector<HTMLInputElement>(`[name=docnum_${kind}]`)?.value ?? '').replace(/\s/g, '');
      const expiresOn = root.querySelector<HTMLInputElement>(`[name=docexp_${kind}]`)?.value ?? '';
      const errors: Record<string, string> = {};
      if (kind === 'fssai' && !/^\d{14}$/.test(number)) errors[`docnum_${kind}`] = 'The FSSAI number has 14 digits.';
      if (!expiresOn) errors[`docexp_${kind}`] = 'Enter the date it is valid until.';
      else if (expiresOn < new Date().toISOString().slice(0, 10)) errors[`docexp_${kind}`] = 'This document has expired. Upload the renewed one.';
      if (Object.keys(errors).length) {
        input.value = '';
        return showError('Enter the document’s number and date first.', errors);
      }
      extra = { docNumber: number, expiresOn };
    }
    void guarded(null, '', async () => {
      if (step >= 2) collect();
      view = await api.application.uploadDocument(kind, file, extra);
      if (api.serverDocuments.available()) serverDocs = await api.serverDocuments.list().catch(() => serverDocs);
      render();
      toast(`${DOC_KIND_LABEL[kind]} uploaded. It stays unverified until Mithren Agro reviews it.`);
    });
  });

  on(root, 'change', '[name=pickupSameAsBusiness]', (_e, el) => {
    $('#pickup-wrap', root)!.hidden = (el as HTMLInputElement).checked;
  });
  on(root, 'change', '[name=businessType],[name=gstStatus]', () => {
    collect();
    render();
  });
  on(root, 'change', '[name=claimsOrganic]', (_e, el) => {
    $('#organic-wrap', root)!.hidden = (el as HTMLInputElement).value !== 'yes';
  });
  on(root, 'click', '[data-action=edit-bank]', () => {
    $('#bank-form', root)!.hidden = false;
    ($('#f_holderName', root) as HTMLInputElement | null)?.focus();
  });
  on(root, 'click', '[data-action=save-bank]', (_e, el) => {
    const f = formValues(form());
    const input = { holderName: f.holderName ?? '', accountNumber: f.accountNumber ?? '', accountNumberConfirm: f.accountNumberConfirm ?? '', ifsc: (f.ifsc ?? '').toUpperCase(), bankName: f.bankName ?? '' };
    const errors = validateBank(input);
    if (Object.keys(errors).length) return showError('Please fix the bank details.', errors);
    void guarded(el as HTMLButtonElement, 'Saving…', async () => {
      const a = account;
      if (a) {
        const bank = { account_holder_name: input.holderName.trim(), ifsc_code: input.ifsc.trim(), account_number: input.accountNumber.replace(/\s/g, '') };
        await withSeller(a, (id) => api.shopDetails.saveBank(id, bank));
      }
      view = await api.application.saveBank(input);
      render();
      toast('Bank details saved securely');
    });
  });
};

export default page;
