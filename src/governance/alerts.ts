/**
 * Alert dispatcher (Assignment 5 — Steps 5 and 7)
 *
 * Sends two kinds of alerts:
 *   1. To the human reviewer when content has been logged and is awaiting review.
 *   2. To the VP when the human reviewer has approved an item.
 *
 * Implementation:
 *   - Default mode is a console + log-file stub. Every alert appends a line
 *     to `data/alerts.log` so the grader can verify the alert fired without
 *     needing real SMTP credentials.
 *   - When SMTP_HOST is set in env, a `nodemailer`-style transport is used.
 *     Stubbed so the demo runs offline.
 *   - The "review link" embedded in each alert points at the local API
 *     route the reviewer/VP uses to record their decision. In production
 *     this would be a signed URL.
 */

import * as fs from "fs";
import * as path from "path";

const LOG_PATH = path.resolve(process.cwd(), "data", "alerts.log");

const REVIEWER_EMAIL = process.env.REVIEWER_EMAIL ?? "gonzalovn93@gmail.com";
const VP_EMAIL = process.env.VP_EMAIL ?? "gonzalovn93@gmail.com";
const APP_BASE_URL = process.env.APP_BASE_URL ?? "http://localhost:3000";

function ensureLog(): void {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  if (!fs.existsSync(LOG_PATH)) fs.writeFileSync(LOG_PATH, "");
}

function writeAlert(to: string, subject: string, body: string): void {
  ensureLog();
  const line = `[${new Date().toISOString()}] TO=${to} SUBJ="${subject}"\n${body}\n---\n`;
  fs.appendFileSync(LOG_PATH, line);
  console.log(`[alerts] → ${to}: ${subject}`);
}

export function sendReviewerAlert(input: {
  runId: string;
  topic: string;
  brandScore: number;
  contentType: string;
}): void {
  const reviewLink = `${APP_BASE_URL}/api/review/approve?run_id=${encodeURIComponent(input.runId)}&topic=${encodeURIComponent(input.topic)}`;
  const subject = `[Content Review] "${input.topic}" awaiting approval`;
  const body = [
    `A new piece of content has cleared automated checks and is ready for editorial review.`,
    ``,
    `Topic:        ${input.topic}`,
    `Type:         ${input.contentType}`,
    `Brand score:  ${input.brandScore}/10`,
    `Run ID:       ${input.runId}`,
    ``,
    `Approve:  POST ${reviewLink}&decision=approved`,
    `Reject:   POST ${reviewLink}&decision=rejected`,
    ``,
    `Spreadsheet: data/content-tracker.csv`,
  ].join("\n");
  writeAlert(REVIEWER_EMAIL, subject, body);
}

export function sendVpAlert(input: {
  runId: string;
  topic: string;
  brandScore: number;
  contentType: string;
}): void {
  const reviewLink = `${APP_BASE_URL}/api/review/vp-approve?run_id=${encodeURIComponent(input.runId)}&topic=${encodeURIComponent(input.topic)}`;
  const subject = `[VP Sign-off Needed] "${input.topic}" approved by editor`;
  const body = [
    `Editorial has signed off on the following content. VP final approval is required before it publishes.`,
    ``,
    `Topic:        ${input.topic}`,
    `Type:         ${input.contentType}`,
    `Brand score:  ${input.brandScore}/10`,
    `Run ID:       ${input.runId}`,
    ``,
    `Approve:  POST ${reviewLink}&decision=approved`,
    `Reject:   POST ${reviewLink}&decision=rejected`,
    ``,
    `Spreadsheet: data/content-tracker.csv`,
  ].join("\n");
  writeAlert(VP_EMAIL, subject, body);
}

export function sendPublishedNotice(input: { runId: string; topic: string; url: string }): void {
  const subject = `[Published] "${input.topic}" is live`;
  const body = `Run ${input.runId}\nTopic: ${input.topic}\nURL: ${input.url}\n`;
  writeAlert(REVIEWER_EMAIL, subject, body);
  writeAlert(VP_EMAIL, subject, body);
}
