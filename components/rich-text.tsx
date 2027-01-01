"use client";

import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { FiBold, FiImage, FiItalic, FiLink, FiList, FiUnderline } from "react-icons/fi";
import { containsHtml, sanitizeHtml } from "../lib/html";

type EditorProps = {
  name: string;
  label: string;
  defaultValue?: string;
  placeholder?: string;
};

export function RichTextEditor({ name, label, defaultValue = "", placeholder }: EditorProps) {
  const [mode, setMode] = useState<"visual" | "html">("visual");
  const [html, setHtml] = useState(defaultValue);
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const editorRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const selectionRef = useRef<Range | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryItems, setLibraryItems] = useState<{ url: string; filename: string; altText?: string | null }[]>([]);

  useEffect(() => {
    if (mode === "visual" && editorRef.current) {
      editorRef.current.innerHTML = htmlRef.current;
    }
  }, [mode]);

  function sync() {
    setHtml(editorRef.current?.innerHTML ?? "");
  }

  function exec(command: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
    sync();
  }

  function addLink() {
    const url = window.prompt("Enter URL", "https://");
    if (url) exec("createLink", url);
  }

  function rememberSelection() {
    const selection = window.getSelection();
    if (selection?.rangeCount && editorRef.current?.contains(selection.anchorNode)) {
      selectionRef.current = selection.getRangeAt(0).cloneRange();
    }
  }

  async function insertImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose an image file");
      return;
    }
    try {
      const form = new FormData();
      form.append("image", file);
      const response = await fetch("/api/admin/upload", { method: "POST", body: form, credentials: "include" });
      const result = await response.json().catch(() => ({})) as { url?: string; error?: string };
      if (!response.ok || !result.url) throw new Error(result.error || "Image upload failed");

      insertImageUrl(result.url, file.name.replace(/\.[^.]+$/, ""));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Image upload failed");
    } finally {
      if (imageInputRef.current) imageInputRef.current.value = "";
    }
  }

  function insertImageUrl(url: string, alt = "") {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    if (selectionRef.current && editor.contains(selectionRef.current.startContainer)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(selectionRef.current);
    }
    document.execCommand("insertImage", false, url);
    const inserted = editor.querySelectorAll<HTMLImageElement>("img");
    const image = inserted[inserted.length - 1];
    if (image) {
      image.alt = alt;
      image.style.maxWidth = "100%";
      image.style.height = "auto";
    }
    sync();
    toast.success("Image added to description");
  }

  async function toggleLibrary() {
    rememberSelection();
    const next = !libraryOpen;
    setLibraryOpen(next);
    if (!next || libraryItems.length) return;
    setLibraryLoading(true);
    try {
      const response = await fetch("/api/admin/media", { credentials: "include" });
      const result = await response.json().catch(() => ({})) as { items?: { url: string; filename: string; altText?: string | null }[] } | { url: string; filename: string; altText?: string | null }[];
      if (!response.ok) throw new Error("Could not load image library");
      setLibraryItems(Array.isArray(result) ? result : result.items ?? []);
    } catch {
      toast.error("Could not load image library");
    } finally {
      setLibraryLoading(false);
    }
  }

  const btn =
    "grid h-8 w-8 place-items-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:bg-white/5 dark:text-slate-100 [&_svg]:block [&_svg]:shrink-0 [&_svg]:text-current";

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-gray-700 dark:text-slate-200">{label}</span>
        <div className="flex overflow-hidden rounded-lg border border-slate-200 text-[11px] font-bold dark:border-white/10">
          <button
            type="button"
            onClick={() => setMode("visual")}
            className={`px-3 py-1 transition-colors ${mode === "visual" ? "bg-primary text-white" : "bg-white text-slate-500 hover:text-primary dark:bg-white/5 dark:text-slate-300"}`}
          >
            Visual
          </button>
          <button
            type="button"
            onClick={() => setMode("html")}
            className={`px-3 py-1 transition-colors ${mode === "html" ? "bg-primary text-white" : "bg-white text-slate-500 hover:text-primary dark:bg-white/5 dark:text-slate-300"}`}
          >
            HTML
          </button>
        </div>
      </div>

      <input type="hidden" name={name} value={html} />

      {mode === "visual" ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-white/10">
          <div className="rt-toolbar flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-white/10 dark:bg-white/5">
            <button type="button" className={btn} title="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("bold")}>
              <FiBold size={14} />
            </button>
            <button type="button" className={btn} title="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("italic")}>
              <FiItalic size={14} />
            </button>
            <button type="button" className={btn} title="Underline" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("underline")}>
              <FiUnderline size={14} />
            </button>
            <button type="button" className={`${btn} text-[11px] font-bold`} title="Heading" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("formatBlock", "<h3>")}>
              H3
            </button>
            <button type="button" className={btn} title="Bulleted list" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("insertUnorderedList")}>
              <FiList size={14} />
            </button>
            <button type="button" className={`${btn} text-[11px] font-bold`} title="Numbered list" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("insertOrderedList")}>
              1.
            </button>
            <button type="button" className={btn} title="Link" onMouseDown={(e) => e.preventDefault()} onClick={addLink}>
              <FiLink size={14} />
            </button>
            <button type="button" className={btn} title="Upload and insert image" onMouseDown={(e) => { rememberSelection(); e.preventDefault(); }} onClick={() => imageInputRef.current?.click()}>
              <FiImage size={15} />
            </button>
            <input ref={imageInputRef} type="file" accept="image/*" className="sr-only" onChange={(event) => void insertImage(event.target.files?.[0])} />
            <button type="button" className={`${btn} w-auto px-2 text-[11px] font-bold`} title="Choose from existing images" onMouseDown={(e) => { rememberSelection(); e.preventDefault(); }} onClick={() => void toggleLibrary()}>
              Existing
            </button>
            <button type="button" className={`${btn} w-auto px-2 text-[11px] font-bold`} title="Clear formatting" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("removeFormat")}>
              Clear
            </button>
          </div>
          {libraryOpen && (
            <div className="max-h-64 overflow-y-auto border-b border-slate-200 bg-white p-2 dark:border-white/10 dark:bg-white/5">
              {libraryLoading ? (
                <p className="p-2 text-xs text-slate-500">Loading image library...</p>
              ) : libraryItems.length ? (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {libraryItems.map((item) => (
                    <button key={item.url} type="button" title={item.filename} className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10" onMouseDown={(e) => e.preventDefault()} onClick={() => { insertImageUrl(item.url, item.altText || item.filename.replace(/\.[^.]+$/, "")); setLibraryOpen(false); }}>
                      <img src={item.url} alt={item.altText || item.filename} className="h-20 w-full object-cover" loading="lazy" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="p-2 text-xs text-slate-500">No images in library yet.</p>
              )}
            </div>
          )}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            data-placeholder={placeholder}
            onInput={sync}
            onBlur={sync}
            onKeyUp={rememberSelection}
            onMouseUp={rememberSelection}
            className="rt-editor min-h-[120px] max-h-[420px] overflow-y-auto bg-white px-3 py-2 text-sm leading-relaxed text-slate-700 outline-none dark:bg-transparent dark:text-slate-200"
          />
        </div>
      ) : (
        <textarea
          value={html}
          onChange={(e) => setHtml(e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          className="min-h-[120px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs leading-relaxed text-slate-700 outline-none focus:border-primary dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
        />
      )}
      <p className="mt-1.5 text-[11px] text-gray-400 dark:text-slate-500">
        Use the Visual tab for rich formatting, or the HTML tab to paste raw HTML. Plain text works too.
      </p>
    </div>
  );
}

export function RichContent({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  if (containsHtml(value)) {
    return <div className={`rt-content ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: sanitizeHtml(value) }} />;
  }
  return <div className={`${className ?? ""} whitespace-pre-line`}>{value}</div>;
}
