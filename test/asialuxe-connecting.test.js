'use strict';
// Asialuxe: ulanishli (2+ segment) reysli paket — muntazam reys (GDS), charter emas; to'g'ridan-to'g'ri charter o'zgarmaydi (2026-12-22)
const test = require('node:test');
const assert = require('node:assert');
const asialuxe = require('../server/live/asialuxe');

const OP = { id: 'asialuxe' };
const response = (segments) => ({
  direction: { name: 'Фукуок', channel: 'charter', arrive: 'PQC' },
  flight: { offers: [{ result_id: 'F1', segments }] },
  hotels: [{ id: 1, name: 'Pepper Farm Phu Quoc Bungalow', currency: 'USD', nights: 7, flight: { result_id: 'F1' },
    rooms: [{ name: 'Banana Bungalow', board: 'RO', package_total: 2241, currency: 'USD' }] }]
});

test('Asialuxe: ulanishli reys (TAS → IST → PQC) — GDS (muntazam), qayerdan ulanishi bilan', () => {
  const [o] = asialuxe.parseHotels(OP, response([
    { departure: 'TAS', departure_date: '2027-02-11', departure_time: '13:10', arrival: 'IST', is_return: false },
    { departure: 'IST', departure_date: '2027-02-11', departure_time: '20:00', arrival: 'PQC', is_return: false },
    { departure: 'PQC', departure_date: '2027-02-18', departure_time: '10:00', arrival: 'TAS', is_return: true }
  ]), { date: '2027-02-11', nights: 7, adults: 2 }, 'Фукуок');
  assert.equal(o.gds, true);
  assert.equal(o.stops, 1);
  assert.equal(o.via, 'IST');
  assert.equal(o.depDate, '2027-02-11');
});

test('Asialuxe: to\'g\'ridan-to\'g\'ri charter reys — charter bo\'lib qoladi', () => {
  const [o] = asialuxe.parseHotels(OP, response([
    { departure: 'TAS', departure_date: '2027-02-10', departure_time: '04:55', arrival: 'PQC', is_return: false },
    { departure: 'PQC', departure_date: '2027-02-17', departure_time: '10:00', arrival: 'TAS', is_return: true }
  ]), { date: '2027-02-10', nights: 7, adults: 2 }, 'Фукуок');
  assert.equal(o.gds, false);
  assert.equal(o.stops, undefined);
});
