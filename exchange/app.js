'use strict';

const CGI = '/cgi-bin/exchange.cgi';
const $ = (id) => document.getElementById(id);
const fields = ['instrument_id', 'side', 'price', 'quantity_lots'];
let instruments = [];
let instrumentsReady = false;
let submitting = false;
let ordersRequest = 0;

class ApiError extends Error {
  constructor(status, message, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

async function request(resource, body) {
  const url = resource ? `${CGI}?resource=${resource}` : CGI;
  const response = await fetch(url, body ? {
    method: 'POST', body, headers: { Accept: 'application/json' }
  } : { headers: { Accept: 'application/json' }, cache: 'no-store' });
  let data;
  try { data = await response.json(); }
  catch { throw new ApiError(response.status, 'Сервер вернул некорректный ответ.'); }
  if (!response.ok) {
    const message = typeof data?.error?.message === 'string' ? data.error.message : `Ошибка сервера (HTTP ${response.status}).`;
    throw new ApiError(response.status, message, data?.error?.field);
  }
  return { status: response.status, data };
}

function active(instrument) {
  return [true, 1, '1', 'true', 't'].includes(instrument.active);
}

function hasActiveInstrument() {
  return instruments.some(active);
}

function connection(label, state = '') {
  $('connection').textContent = label;
  $('connection').className = `connection ${state}`;
}

function selectedInstrument() {
  return instruments.find(item => String(item.id) === $('instrument_id').value);
}

function updateInstrumentMeta() {
  const item = selectedInstrument();
  $('instrument-meta').textContent = item ? [
    active(item) ? 'Доступен для торгов' : 'Торги приостановлены',
    item.price_step != null ? `Шаг цены: ${item.price_step}` : '',
    item.lot_size != null ? `Размер лота: ${item.lot_size}` : ''
  ].filter(Boolean).join(' · ') : 'Выберите активный инструмент.';
  updatePriceHint();
}

// Сравниваем десятичные строки в целых единицах, без погрешности float.
// Предупреждение не блокирует запрос: окончательное решение принимает CGI.
function updatePriceHint() {
  const hint = $('price-hint');
  const price = $('price').value.trim();
  const step = String(selectedInstrument()?.price_step ?? '');
  let mismatch = false;
  if (/^\d+(?:\.\d+)?$/.test(price) && /^\d+(?:\.\d+)?$/.test(step) && /[1-9]/.test(step)) {
    const scale = Math.max(price.split('.')[1]?.length ?? 0, step.split('.')[1]?.length ?? 0);
    const scaled = (value) => {
      const [whole, fraction = ''] = value.split('.');
      return BigInt(whole + fraction.padEnd(scale, '0'));
    };
    mismatch = scaled(price) % scaled(step) !== 0n;
  }
  hint.textContent = mismatch ? `Цена не кратна шагу ${step}; сервер проверит её при отправке.` : 'Цена за единицу, с точкой.';
  hint.classList.toggle('warning', mismatch);
}

function updateFormState() {
  $('order-fields').disabled = submitting || !instrumentsReady || !hasActiveInstrument();
  $('submit-order').textContent = submitting ? 'Отправка…' : 'Отправить заявку';
}

async function loadInstruments() {
  instrumentsReady = false;
  updateFormState();
  $('retry-instruments').hidden = true;
  connection('Подключение…');
  try {
    const { data } = await request('instruments');
    if (!Array.isArray(data?.instruments)) throw new Error('Некорректный справочник инструментов.');
    instruments = data.instruments;
    const select = $('instrument_id');
    const previous = select.value;
    select.replaceChildren();
    const placeholder = new Option('Выберите инструмент', '');
    select.add(placeholder);
    for (const instrument of instruments) {
      const option = new Option(`${instrument.symbol}${active(instrument) ? '' : ' — недоступен'}`, String(instrument.id));
      option.disabled = !active(instrument);
      select.add(option);
    }
    if (instruments.some(i => active(i) && String(i.id) === previous)) select.value = previous;
    instrumentsReady = true;
    updateInstrumentMeta();
    if (!hasActiveInstrument()) $('instrument-meta').textContent = 'Нет доступных для торгов инструментов.';
    $('retry-instruments').hidden = hasActiveInstrument();
    connection('Сервис доступен', 'online');
  } catch (error) {
    $('instrument_id').replaceChildren(new Option('Не удалось загрузить', ''));
    $('instrument-meta').textContent = `Ошибка загрузки: ${error instanceof ApiError ? error.message : 'проверьте подключение к сервису.'}`;
    $('retry-instruments').hidden = false;
    connection('Сервис недоступен', 'offline');
  } finally { updateFormState(); }
}

const displaySide = { buy: 'Покупка', sell: 'Продажа' };
const displayStatus = { accepted: 'Принята', active: 'Активна', open: 'Открыта', pending: 'Ожидает', new: 'Новая', filled: 'Исполнена', rejected: 'Отклонена', cancelled: 'Отменена', canceled: 'Отменена' };

function cell(row, value, badge = '') {
  const td = document.createElement('td');
  if (badge) {
    const span = document.createElement('span');
    span.classList.add('badge');
    if (['buy', 'sell', 'accepted', 'rejected'].includes(badge)) span.classList.add(badge);
    span.textContent = value ?? '—';
    td.append(span);
  } else td.textContent = value ?? '—';
  row.append(td);
}

function renderOrders(orders) {
  const body = $('orders-body');
  body.replaceChildren();
  for (const order of orders) {
    const row = document.createElement('tr');
    const symbol = order.symbol ?? instruments.find(i => String(i.id) === String(order.instrument_id))?.symbol ?? order.instrument_id;
    cell(row, order.id);
    cell(row, symbol);
    cell(row, Object.hasOwn(displaySide, order.side) ? displaySide[order.side] : order.side, order.side || 'neutral');
    cell(row, order.price);
    cell(row, order.quantity_lots);
    cell(row, Object.hasOwn(displayStatus, order.status) ? displayStatus[order.status] : order.status, order.status || 'neutral');
    cell(row, order.created_at);
    body.append(row);
  }
  $('order-count').textContent = orders.length;
  $('table-wrap').hidden = !orders.length;
}

async function loadOrders() {
  const current = ++ordersRequest;
  const message = $('orders-message');
  $('refresh-orders').disabled = true;
  message.hidden = false;
  message.className = 'list-message';
  message.textContent = 'Загрузка заявок…';
  try {
    const { data } = await request('orders');
    if (!Array.isArray(data?.orders)) throw new Error('Некорректный список заявок.');
    if (current !== ordersRequest) return;
    renderOrders(data.orders);
    message.hidden = data.orders.length > 0;
    message.textContent = 'Заявок пока нет. Подайте первую заявку через форму.';
    $('list-footer').textContent = `Обновлено: ${new Date().toLocaleTimeString('ru-RU')}`;
  } catch (error) {
    if (current !== ordersRequest) return;
    message.hidden = false;
    message.className = 'list-message error';
    message.textContent = `Не удалось обновить список. ${error instanceof ApiError ? error.message : 'Проверьте подключение.'} Нажмите «Обновить», чтобы повторить.`;
    $('list-footer').textContent = 'Если таблица уже содержит записи, они могут быть устаревшими.';
  } finally {
    if (current === ordersRequest) $('refresh-orders').disabled = false;
  }
}

function setFieldError(field, message) {
  if (!fields.includes(field)) return false;
  $(field).setAttribute('aria-invalid', 'true');
  const error = $(`${field}-error`);
  error.textContent = message;
  error.hidden = false;
  return true;
}

function clearFieldError(field) {
  $(field).removeAttribute('aria-invalid');
  const error = $(`${field}-error`);
  error.hidden = true;
  error.textContent = '';
}

function showMessage(message, kind) {
  const element = $('form-message');
  element.textContent = message;
  element.className = `notice ${kind}`;
  element.hidden = !message;
}

function validate(values) {
  const errors = {};
  const item = selectedInstrument();
  if (!item || !active(item)) errors.instrument_id = 'Выберите доступный инструмент.';
  if (!['buy', 'sell'].includes(values.side)) errors.side = 'Выберите покупку или продажу.';
  if (!/^\d+(?:\.\d+)?$/.test(values.price) || !/[1-9]/.test(values.price)) errors.price = 'Введите положительную цену с десятичной точкой.';
  if (!/^\d+$/.test(values.quantity_lots) || !/[1-9]/.test(values.quantity_lots)) errors.quantity_lots = 'Введите целое число лотов больше нуля.';
  // Кратность цены шагу проверяет CGI: 100.12 должна дойти до сервера.
  for (const [field, message] of Object.entries(errors)) setFieldError(field, message);
  return Object.keys(errors)[0];
}

async function submitOrder(event) {
  event.preventDefault();
  if (submitting || !instrumentsReady || !hasActiveInstrument()) return;
  fields.forEach(clearFieldError);
  showMessage('', '');
  const values = Object.fromEntries(fields.map(field => [field, $(field).value.trim()]));
  const firstError = validate(values);
  if (firstError) { $(firstError).focus(); return; }
  submitting = true;
  updateFormState();
  showMessage('Отправляем заявку на сервер…', '');
  let focusField;
  try {
    const { status, data } = await request(null, new URLSearchParams(values));
    if (status !== 201 || data?.order?.id == null) throw new ApiError(status, 'Не удалось подтвердить номер заявки.');
    const order = data.order;
    const orderStatus = order.status == null ? 'Принята' : (Object.hasOwn(displayStatus, order.status) ? displayStatus[order.status] : order.status);
    showMessage(`Заявка № ${order.id} принята. Статус: ${orderStatus}.`, 'success');
    // Подтверждение POST сохраняется независимо от результата следующего GET.
    await loadOrders();
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      showMessage(error.message, 'error');
      if (setFieldError(error.field, error.message)) focusField = error.field;
    } else {
      showMessage(`${error instanceof ApiError ? error.message : 'Не удалось связаться с сервером.'} Проверьте список заявок перед повторной отправкой.`, 'error');
    }
  } finally {
    submitting = false;
    updateFormState();
    if (focusField) $(focusField).focus();
  }
}

for (const field of fields) {
  $(field).addEventListener('input', () => clearFieldError(field));
  $(field).addEventListener('change', () => clearFieldError(field));
}
$('instrument_id').addEventListener('change', updateInstrumentMeta);
$('price').addEventListener('input', updatePriceHint);
$('order-form').addEventListener('submit', submitOrder);
$('refresh-orders').addEventListener('click', loadOrders);
$('retry-instruments').addEventListener('click', loadInstruments);
// Два GET при открытии страницы; запросы независимы.
loadInstruments();
loadOrders();
