import { Directory, File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

import type { PublicUser } from './api/auth';
import { getCustomerStatement, type Customer, type CustomerAccount, type StatementEntry } from './api/customers';
import { A4 } from './receipt/receiptHtml';
import { formatMoney } from './theme';

// A shop's account statement as a PDF: the business's header, the shop,
// the balance summary, and every entry with its running balance, oldest
// first, the way a paper ledger reads. A Pro feature; the screen checks the
// plan. Built from the server's statement, so the figures are the same ones
// the app shows.

const PAGE_SIZE = 500; // the API's maximum
const MAX_PAGES = 20;

function escapeHtml(value: string | number | null | undefined) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(value: string) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

function buildHtml(user: PublicUser, customer: Customer, account: CustomerAccount, entries: StatementEntry[]) {
  const rows = entries
    .map(
      (entry) => `
      <tr class="${entry.voided ? 'voided' : ''}">
        <td>${escapeHtml(formatDate(entry.date))}</td>
        <td>${escapeHtml(entry.description)}${entry.voided ? ' <span class="tag">VOID</span>' : ''}</td>
        <td>${escapeHtml(entry.reference ?? '')}</td>
        <td class="num">${entry.debit ? escapeHtml(formatMoney(entry.debit)) : ''}</td>
        <td class="num">${entry.credit ? escapeHtml(formatMoney(entry.credit)) : ''}</td>
        <td class="num">${escapeHtml(formatMoney(entry.balance))}</td>
      </tr>`
    )
    .join('');

  const logo = user.logo ? `<img class="logo" src="${escapeHtml(user.logo)}" />` : '';
  const balanceLabel = account.balance > 0 ? 'Balance due' : account.balance < 0 ? 'Advance (in credit)' : 'Balance';

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, Roboto, Arial, sans-serif; color: #1a2233; margin: 0; padding: 28px 32px; font-size: 11px; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid #0F172A; padding-bottom: 12px; }
  .logo { width: 52px; height: 52px; object-fit: contain; }
  .company { font-size: 20px; font-weight: 800; }
  .tagline { color: #5b6472; margin-top: 2px; }
  .title { margin-left: auto; text-align: right; }
  .title h1 { font-size: 16px; margin: 0; letter-spacing: 1px; }
  .title div { color: #5b6472; margin-top: 2px; }
  .shop { margin: 16px 0; display: flex; justify-content: space-between; gap: 16px; }
  .shop .name { font-size: 15px; font-weight: 700; }
  .muted { color: #5b6472; }
  .summary { display: flex; gap: 8px; margin-bottom: 16px; }
  .box { flex: 1; border: 1px solid #e6eaf0; border-radius: 8px; padding: 8px 10px; }
  .box .label { color: #5b6472; font-size: 10px; text-transform: uppercase; letter-spacing: .5px; }
  .box .value { font-size: 14px; font-weight: 800; margin-top: 2px; }
  .box.total { background: #0F172A; color: #fff; border-color: #0F172A; }
  .box.total .label { color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; background: #f4f6f9; font-size: 10px; text-transform: uppercase; letter-spacing: .4px; color: #3a4250; padding: 6px; }
  td { padding: 6px; border-bottom: 1px solid #eef1f5; vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr { page-break-inside: avoid; }
  tr.voided td { color: #9aa3af; text-decoration: line-through; }
  .tag { font-size: 9px; font-weight: 700; color: #b3261e; text-decoration: none; }
  .foot { margin-top: 18px; color: #5b6472; font-size: 10px; text-align: center; }
</style></head><body>
  <div class="head">
    ${logo}
    <div>
      <div class="company">${escapeHtml(user.companyName ?? 'Statement')}</div>
      ${user.tagline ? `<div class="tagline">${escapeHtml(user.tagline)}</div>` : ''}
    </div>
    <div class="title"><h1>ACCOUNT STATEMENT</h1><div>As of ${escapeHtml(new Date().toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }))}</div></div>
  </div>
  <div class="shop">
    <div>
      <div class="name">${escapeHtml(customer.name)}</div>
      <div class="muted">${escapeHtml(customer.code)}${customer.contactPerson ? ` · ${escapeHtml(customer.contactPerson)}` : ''}</div>
      ${customer.address || customer.cityArea ? `<div class="muted">${escapeHtml([customer.address, customer.cityArea].filter(Boolean).join(', '))}</div>` : ''}
    </div>
    ${customer.phone ? `<div class="muted">${escapeHtml(customer.phone)}</div>` : ''}
  </div>
  <div class="summary">
    <div class="box"><div class="label">Opening</div><div class="value">Rs ${escapeHtml(formatMoney(account.openingBalance))}</div></div>
    <div class="box"><div class="label">Orders</div><div class="value">Rs ${escapeHtml(formatMoney(account.billed))}</div></div>
    <div class="box"><div class="label">Payments</div><div class="value">Rs ${escapeHtml(formatMoney(account.paid))}</div></div>
    <div class="box total"><div class="label">${balanceLabel}</div><div class="value">Rs ${escapeHtml(formatMoney(Math.abs(account.balance)))}</div></div>
  </div>
  <table>
    <thead><tr><th>Date</th><th>Details</th><th>Ref.</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="muted">No entries yet.</td></tr>'}</tbody>
  </table>
  <div class="foot">Cancelled orders are not included. Voided payments are shown struck through and do not affect the balance.</div>
</body></html>`;
}

export async function shareCustomerStatement(user: PublicUser, customer: Customer) {
  // Every page, newest first from the API, then turned oldest first.
  const entries: StatementEntry[] = [];
  let account: CustomerAccount | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await getCustomerStatement(customer.id, { page, limit: PAGE_SIZE });
    account = result.account;
    entries.push(...result.entries);
    if (page >= result.pagination.totalPages) break;
  }
  if (!account) throw new Error('Could not load the statement.');
  entries.reverse();

  const { base64 } = await Print.printToFileAsync({
    html: buildHtml(user, customer, account, entries),
    width: A4.width,
    height: A4.height,
    base64: true,
  });
  if (!base64) throw new Error('The PDF was created but could not be read back.');

  const dir = new Directory(Paths.cache, 'statements');
  if (!dir.exists) dir.create({ idempotent: true });
  const safeName = customer.name.replace(/[^\w-]+/g, '-').replace(/-+/g, '-').slice(0, 40);
  const file = new File(dir, `statement-${safeName}-${new Date().toISOString().slice(0, 10)}.pdf`);
  if (file.exists) file.delete();
  file.write(base64, { encoding: 'base64' });

  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device.');
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/pdf',
    UTI: 'com.adobe.pdf',
    dialogTitle: `Statement - ${customer.name}`,
  });
}
