// /seller/terms and /seller/privacy: the Seller Terms and Conditions and the Privacy Policy.

import type { Page } from '../router.js';
import { html, type Raw } from '../ui/dom.js';
import { SELLER_SUPPORT_EMAIL } from '../lib.js';

interface Section {
  title: string;
  text?: (string | Raw)[];
  list?: (string | Raw)[];
}

const email = html`<a href="mailto:${SELLER_SUPPORT_EMAIL}">${SELLER_SUPPORT_EMAIL}</a>`;

const TERMS: Section[] = [
  { title: 'About these terms', text: ['These terms are between you, the seller, and Mithren Agro. When you submit your seller application, you agree to them.'] },
  { title: 'Who can sell', list: ['You must be 18 or older.', 'Farmers, shop owners, companies, farmer groups and cooperative societies can apply.'] },
  { title: 'Your account', list: ['Give correct details and update them when they change.', 'Do not share your password or OTP with anyone.', 'You are responsible for everything done from your account.'] },
  { title: 'Approval', list: ['We check your details and documents before approving your account.', 'Your products are shown to customers only after we approve them.', 'We may ask for more documents, or say no to an application or a product.'] },
  {
    title: 'Your products',
    list: [
      'The name, photo, price, weight and stock of each product must be correct.',
      'Products must be fresh, safe and good quality.',
      'Have any licence the law asks for, like FSSAI for food items.',
      'Call a product organic only if you have a valid organic certificate for it.',
      'Sell only in the categories open on Mithren Agro.',
    ],
  },
  {
    title: 'Orders',
    list: [
      'Accept a new order within the given time, usually 30 minutes. If you don’t, it is cancelled automatically.',
      'Pack the order well and keep it ready on time. Our delivery partner will pick it up.',
      'If you reject or cancel an order, give a reason. The customer will see it.',
      'Too many rejected or cancelled orders can affect your account.',
    ],
  },
  { title: 'Returns and refunds', text: ['If a customer gets a wrong, damaged or poor quality product, we will check it and may give a refund. We will tell you if it affects your earnings.'] },
  { title: 'Commission', list: ['We take a small commission on each item sold.', 'You can see the current rates on your Earnings page.', 'If the rates change, we will tell you first. New rates apply only to new orders.'] },
  {
    title: 'Payments to you',
    list: [
      'Your money for an order becomes ready some days after the order is delivered.',
      'We pay you every week or every 15 days, as you choose, to your bank account.',
      'Commission and any refunds are taken out before we pay you.',
      'We check your bank proof before your first payment.',
    ],
  },
  { title: 'Taxes', text: ['You take care of your own GST and income tax.'] },
  { title: 'Customer details', text: ['Use a customer’s name, phone number and address only for their order. Do not keep, share or use them for anything else.'] },
  {
    title: 'Not allowed',
    list: ['Fake or unsafe products.', 'Wrong claims, fake orders or fake reviews.', 'Photos or text copied from others.', 'Asking customers to buy from you outside Mithren Agro.'],
  },
  {
    title: 'Stopping an account',
    list: ['If these terms are not followed, we may hide your products, or pause or close your account. We will tell you the reason.', 'You can close your account after finishing your pending orders.'],
  },
  { title: 'Your responsibility', text: ['You are responsible for the products you sell, and for any loss caused by breaking these terms or the law.'] },
  { title: 'Changes', text: ['We may update these terms. We will tell you before any big change.'] },
  { title: 'Law', text: ['These terms follow the laws of India.'] },
  { title: 'Contact us', text: [html`For any question or complaint, email us at ${email}.`] },
];

const PRIVACY: Section[] = [
  { title: 'About this policy', text: ['This policy explains what details Mithren Agro collects from sellers, and how we use and protect them.'] },
  {
    title: 'What we collect',
    list: [
      'Your name, email, phone number and password.',
      'Your shop name, logo and addresses.',
      'Your PAN, GST number and other business details.',
      'Your bank account details and bank proof.',
      'Documents you upload, like licences and certificates.',
      'Your products, photos, prices, stock, orders and earnings.',
    ],
  },
  {
    title: 'Why we use it',
    list: [
      'To create your account and check your email and phone number.',
      'To check your application and products.',
      'To show your shop and products to customers.',
      'To handle orders, pickups, returns and payments.',
      'To send you OTPs and updates about your orders and account.',
      'To stop misuse and to follow the law.',
    ],
  },
  {
    title: 'Who can see it',
    list: [
      'Our team, to check your account and help you.',
      'Customers see only your shop and product details. They do not see your PAN, bank details or documents.',
      'Delivery partners see only what they need to pick up an order.',
      'Companies that help us run the portal, like for storage, email and SMS.',
      'Government offices, only when the law asks for it.',
    ],
  },
  { title: 'We do not sell your details', text: ['We never sell your details to anyone.'] },
  {
    title: 'How we keep it safe',
    list: [
      'Your details are sent over a secure connection.',
      'Your password is stored in a way that no one can read.',
      'We keep only the last 4 digits of your bank account number.',
      'Your documents are private. Only you and our team can open them.',
    ],
  },
  { title: 'Saved in your browser', text: ['Your login and unfinished forms are saved in your browser, so you can continue later. Signing out removes your login.'] },
  { title: 'How long we keep it', text: ['We keep your details while your account is open. After it is closed, we keep them only as long as the law needs.'] },
  {
    title: 'Your choices',
    list: ['See and correct your details in Store settings, or by emailing us.', 'Ask us to delete your details.', 'Stop using the portal at any time. Your seller account will then be closed.'],
  },
  { title: 'Age', text: ['You must be 18 or older to use the Seller Portal.'] },
  { title: 'Changes', text: ['We may update this policy. We will tell you before any big change.'] },
  { title: 'Contact us', text: [html`For any question or complaint about your details, email us at ${email}.`] },
];

const legalPage =
  (title: string, sections: Section[], other: { href: string; label: string }): Page =>
  ({ root }) => {
    root.innerHTML = html`<article class="legal">
      <h1>${title}</h1>
      <div class="card legal-body">
        ${sections.map(
          (s, i) => html`<section>
            <h2>${i + 1}. ${s.title}</h2>
            ${(s.text ?? []).map((t) => html`<p>${t}</p>`)}
            ${s.list ? html`<ul>${s.list.map((t) => html`<li>${t}</li>`)}</ul>` : ''}
          </section>`,
        )}
      </div>
      <p class="center"><a href="#${other.href}">Read the ${other.label}</a></p>
    </article>`.value;
  };

export const termsPage = legalPage('Seller Terms and Conditions', TERMS, { href: '/seller/privacy', label: 'Privacy Policy' });
export const privacyPage = legalPage('Privacy Policy', PRIVACY, { href: '/seller/terms', label: 'Seller Terms and Conditions' });
