import { z } from "zod";
import { AnalysisError, type PrdAnalysis } from "@req2spec/analysis-core";
import { evidenceSchema, type Contract, type Field } from "@req2spec/schema";

export type ImageEvidence = Extract<z.infer<typeof evidenceSchema>, { type: "image" }>;
export type ImageIssueCode = "IMAGE_TRANSCRIPT_UNVERIFIED" | "IMAGE_REGION_MISSING" | "IMAGE_SOURCE_UNREADABLE";
export interface ImageIssue { code: ImageIssueCode; subject: string; message: string }

export const MIN_READABLE_EDGE = 320;

function sourceOf(prd: PrdAnalysis, imageRef: string) {
  return prd.imageSources?.find(item => item.ref === imageRef);
}

/** Input-level rejection: an image claim that cannot be checked must fail, not silently pass. */
export function validateImageEvidence(evidence: ImageEvidence, prd: PrdAnalysis) {
  const source = sourceOf(prd, evidence.imageRef);
  if (!source) throw new AnalysisError("INVALID_INPUT", "Image evidence references an unregistered image; ingest the image before quoting it");
  if (!source.transcript) throw new AnalysisError("INVALID_INPUT", "Image evidence requires a transcript; tools never read images themselves");
  if (!source.transcript.text.includes(evidence.quote)) {
    throw new AnalysisError("INVALID_INPUT", "Image evidence quote must occur in the bound transcript; recognition itself stays unverified");
  }
  if (evidence.region) {
    const { x, y, w, h } = evidence.region;
    if (x + w > source.width || y + h > source.height) {
      throw new AnalysisError("INVALID_INPUT", "Image evidence region exceeds the registered pixel size");
    }
  }
}

/** Quality-level reporting: unresolved, not rejectable, image conditions. */
export function buildImageAudit(prd: PrdAnalysis, contract: Contract): ImageIssue[] {
  const issues: ImageIssue[] = [];
  const seen = new Set<string>();
  const add = (code: ImageIssueCode, subject: string, message: string) => {
    const key = `${code}:${subject}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ code, subject, message });
  };
  const evidence: ImageEvidence[] = [];
  function visit(fields: Field[]) {
    for (const field of fields) {
      if (field.evidence.type === "image") evidence.push(field.evidence);
      if (field.type === "object") visit(field.children);
      else if (field.type === "array") visit([field.items]);
      else if (field.type === "union") field.variants.forEach(variant => visit([variant]));
    }
  }
  for (const endpoint of contract.endpoints) {
    for (const item of endpoint.evidence) if (item.type === "image") evidence.push(item);
    visit(endpoint.request.fields);
    visit(endpoint.response.fields);
  }
  for (const item of evidence) {
    const source = sourceOf(prd, item.imageRef);
    const subject = `${item.imageRef.slice(7, 15)}:${item.quote.slice(0, 40)}`;
    if (!source) {
      add("IMAGE_SOURCE_UNREADABLE", subject, "图片证据引用的图片未登记或已不可用；该引用无法核对");
      continue;
    }
    if (Math.min(source.width, source.height) < MIN_READABLE_EDGE) {
      add("IMAGE_SOURCE_UNREADABLE", subject, `图片短边 ${Math.min(source.width, source.height)}px 低于 ${MIN_READABLE_EDGE}px，内容不可可靠识别`);
    }
    if (!item.region) add("IMAGE_REGION_MISSING", subject, "图片证据缺少区域，无法定位原文位置");
    else if (item.region.x + item.region.w > source.width || item.region.y + item.region.h > source.height) {
      add("IMAGE_REGION_MISSING", subject, "图片证据区域超出登记尺寸");
    }
    // Region and transcript are independent gaps; a missing region must not hide an unverifiable quote.
    if (!source.transcript) add("IMAGE_TRANSCRIPT_UNVERIFIED", subject, "图片已登记但缺少转写；引用无法核对");
    else add("IMAGE_TRANSCRIPT_UNVERIFIED", subject, "图片证据来自 Agent 转写，转写是否忠实于图像只能由人审确认");
  }
  return issues;
}
