"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { FILE_UPLOAD_HEADER, type FileUploadAnswer } from "@/lib/equipmentFiles";
import { readUploadAnswer, refuseBeforeSending, type ChosenFile, type Upload, type UploadRefusal } from "@/lib/fileUploads";

/** Sends one file as the body of a request. Not with `fetch`, which does not say how much has been sent. */
function sendFile(url: string, file: File, onSent: (sent: number) => void): Promise<FileUploadAnswer> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${url}?${new URLSearchParams({ name: file.name })}`);
    request.setRequestHeader(FILE_UPLOAD_HEADER, "1");
    request.setRequestHeader("content-type", "application/octet-stream");
    // In steps, as each one draws the page.
    let said = 0;
    request.upload.onprogress = ({ loaded, lengthComputable, total }) => {
      const sent = lengthComputable ? Math.floor((loaded / total) * 20) / 20 : 0;
      if (sent > said) onSent((said = sent));
    };
    request.upload.onload = () => onSent(1);
    request.onload = () => resolve(readUploadAnswer(request.responseText));
    request.onerror = request.onabort = request.ontimeout = () => resolve({ ok: false, error: "no-answer" });
    request.send(file);
  });
}

type Batch = { recordId: string; url: string; files: Array<{ id: number; file: File }> };

/**
 * Adds files to records, one after another in the order they were chosen, so that the first picture is the first one
 * there. It belongs to the page, not to what shows it: it goes on while another tab or record is open.
 */
export function useFileUploads({
  maxBytes,
  describe,
  onAdded,
  onRefused,
  onDone
}: {
  maxBytes: number;
  describe: (refusal: UploadRefusal) => string;
  /** A file is stored; the next may still be on its way. */
  onAdded: (recordId: string) => void;
  onRefused: (recordId: string, name: string, reason: string) => void;
  /** All of what was chosen together has been answered. */
  onDone: () => void;
}) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const lastId = useRef(0);
  const latest = useRef({ onAdded, onRefused });

  useEffect(() => {
    latest.current = { onAdded, onRefused };
  });

  const change = (id: number, changed: Partial<Upload>) =>
    setUploads((current) => current.map((upload) => (upload.id === id ? { ...upload, ...changed } : upload)));
  const dismiss = (id: number) => setUploads((current) => current.filter((upload) => upload.id !== id));

  const { mutate } = useMutation({
    // What is chosen while others are on their way waits for them.
    scope: { id: "file-uploads" },
    mutationFn: async ({ files, recordId, url }: Batch) => {
      for (const { id, file } of files) {
        change(id, { state: "sending" });
        const answer = await sendFile(url, file, (sent) => change(id, { sent, state: sent < 1 ? "sending" : "storing" }));
        if (answer.ok) {
          dismiss(id);
          latest.current.onAdded(recordId);
        } else {
          const reason = describe(answer);
          change(id, { state: "refused", reason });
          latest.current.onRefused(recordId, file.name, reason);
        }
      }
    },
    onSettled: onDone
  });

  function add(recordId: string, url: string, chosen: ChosenFile[]) {
    const files: Batch["files"] = [];
    const added = chosen.map((one): Upload => {
      const id = (lastId.current += 1);
      const refusal = refuseBeforeSending(one, maxBytes);
      if (!refusal) files.push({ id, file: one.file });
      return {
        id,
        recordId,
        name: one.file.name,
        sent: 0,
        ...(refusal ? { state: "refused", reason: describe(refusal) } : { state: "waiting" })
      };
    });
    setUploads((current) => [...current, ...added]);
    if (files.length > 0) mutate({ recordId, url, files });
  }

  return { uploads, add, dismiss };
}
