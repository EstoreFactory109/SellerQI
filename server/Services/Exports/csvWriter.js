/**
 * csvWriter.js
 *
 * A row sink that writes CSV text to any writable stream (the gzip -> GridFS pipeline). Same CSV the
 * browser builds with Papa.unparse: UTF-8 with a BOM (so Excel reads euro/pound/rupee signs), fields
 * quoted when they hold a comma, quote, CR/LF or start/end with a space, quotes doubled.
 *
 * Rows are buffered to ~64 KB per write and the stream's backpressure is honoured, so a slow
 * database write cannot make the worker's memory grow with the file.
 */

const { once } = require('events');

const FLUSH_BYTES = 64 * 1024;

/** One CSV field. null / undefined are empty; numbers and booleans are written as is. */
const csvField = (value) => {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'string' ? value : String(value);
    if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
};

const csvLine = (cells) => cells.map(csvField).join(',');

/** Writes `chunk` and waits if the stream asks us to slow down. */
const writeWithBackpressure = async (out, chunk) => {
    if (!out.write(chunk)) await once(out, 'drain');
};

/**
 * @param {import('stream').Writable} out
 * @returns {{ row(cells: any[]): Promise<void>, blank(): Promise<void>, end(): Promise<void>, rows: number }}
 */
const createCsvSink = (out) => {
    let buffer = '﻿';
    const sink = {
        rows: 0,
        async row(cells) {
            buffer += csvLine(cells || []) + '\r\n';
            sink.rows += 1;
            if (buffer.length >= FLUSH_BYTES) {
                const chunk = buffer;
                buffer = '';
                await writeWithBackpressure(out, chunk);
            }
        },
        async blank() {
            await sink.row([]);
        },
        async end() {
            if (buffer) {
                const chunk = buffer;
                buffer = '';
                await writeWithBackpressure(out, chunk);
            }
            await new Promise((resolve, reject) => {
                out.once('error', reject);
                out.end(resolve);
            });
        },
    };
    return sink;
};

module.exports = { createCsvSink, csvField, csvLine, writeWithBackpressure };
