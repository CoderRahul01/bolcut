"use client";

import type { VideoAsset } from "@bolcut/shared";
import { useState } from "react";
import { ArrowDownRight, ArrowRight, AudioLines, Clapperboard, Film, FolderOpen, Layers2, Mic, Plus, Sparkles, Upload, WandSparkles } from "lucide-react";
import { formatDurationCompact } from "@/lib/format";
import { getVideoMediaUrl } from "@/lib/api";

interface StudioHomeProps {
  videos: VideoAsset[];
  isUploading: boolean;
  uploadError: string | null;
  onUpload: (file: File) => void;
  onOpen: (id: string) => void;
}

export function StudioHome({ videos, isUploading, uploadError, onUpload, onOpen }: StudioHomeProps) {
  const [draggingVideo, setDraggingVideo] = useState(false);

  return (
    <main className="home-page">
      <div className="home-shell">
        <aside className="home-sidebar" aria-label="Studio navigation">
          <div className="home-sidebar-label">WORKSPACE</div>
          <a href="#studio" className="home-nav-active"><Layers2 size={17} /> Studio <span>✦</span></a>
          <a href="#your-videos"><FolderOpen size={17} /> Your videos <span>{videos.length}</span></a>
          <div className="home-sidebar-bottom"><span className="home-sidebar-orb"><AudioLines size={18} /></span><div><strong>Made for your voice.</strong><small>English · हिन्दी · Hinglish</small></div></div>
        </aside>
        <div className="home-content" id="studio">
          <div className="home-greeting"><div><span className="home-greeting-dot" /> YOUR CREATIVE STUDIO</div><span>IDEAS IN. STORIES OUT. <Sparkles size={14} /></span></div>
          <section
            className={`hero-panel ${draggingVideo ? "hero-panel-dragging" : ""}`}
            onDragOver={(event) => {
              if (!Array.from(event.dataTransfer.types).includes("Files")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = isUploading ? "none" : "copy";
              if (!isUploading) setDraggingVideo(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingVideo(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDraggingVideo(false);
              const file = event.dataTransfer.files[0];
              if (file && !isUploading) onUpload(file);
            }}
          >
            {draggingVideo && <div className="hero-drop-feedback" aria-hidden="true"><Upload size={22} /><strong>Drop your video to start</strong><span>MP4, MOV, WebM, MKV or M4V</span></div>}
            <div className="hero-art" aria-hidden="true" />
            <div className="hero-copy">
              <div className="hero-kicker"><span /> YOUR VOICE-FIRST VIDEO EDITOR</div>
              <h1>Edit at the speed<br /><em>of your ideas.</em></h1>
              <p>Drop a video here or choose a file, then describe the change you want to make.</p>
              <label className="hero-upload-button"><Plus size={17} /> {isUploading ? "Uploading video…" : "Upload a video"}<input className="sr-only" type="file" disabled={isUploading} accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onUpload(file); }} /></label>
              <a className="hero-secondary" href="#your-videos">View your videos <ArrowDownRight size={16} /></a>
            </div>
            <div className="hero-caption"><AudioLines size={16} /><span>YOUR VOICE IS<br /><strong>THE SHORTCUT.</strong></span></div>
            <span className="hero-index">01 / YOUR STUDIO</span>
          </section>
          {uploadError && <p role="alert" className="home-error">{uploadError}</p>}
          <div className="home-workflow" aria-label="How BolCut works">
            <div><span className="step-icon step-peach"><Upload size={17} /></span><span><small>01 / BRING YOUR STORY</small><strong>Upload your video</strong></span></div><i /><div><span className="step-icon step-purple"><Mic size={17} /></span><span><small>02 / SAY THE WORD</small><strong>Describe your edit</strong></span></div><i /><div><span className="step-icon step-blue"><Clapperboard size={17} /></span><span><small>03 / MAKE IT YOURS</small><strong>Preview &amp; export</strong></span></div>
          </div>
          <section className="library-section" id="your-videos">
            <div className="library-heading"><div><p className="home-eyebrow">YOUR LIBRARY</p><h2>Your videos<span>.</span></h2><p>Open a video to continue editing.</p></div><span className="library-count">{videos.length} {videos.length === 1 ? "VIDEO" : "VIDEOS"}</span></div>
            {videos.length ? <div className="library-grid">{videos.map((video) => <button key={video.id} type="button" onClick={() => onOpen(video.id)} className="library-card" aria-label={`Open ${video.originalFilename} in the editor`}><div className="library-thumb"><video src={`${getVideoMediaUrl(video.mediaUrl)}#t=0.1`} muted playsInline preload="metadata" aria-hidden="true" /><span className="library-time">{formatDurationCompact(video.metadata.durationSec)}</span><span className="library-play" aria-hidden="true"><ArrowRight size={18} /></span></div><div className="library-details"><div><strong title={video.originalFilename}>{video.originalFilename}</strong><small>{video.metadata.width} × {video.metadata.height}</small></div><ArrowRight size={17} /></div></button>)}<label className="library-add"><span><Plus size={24} /></span><strong>New video</strong><small>Make something great</small><input className="sr-only" type="file" disabled={isUploading} accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onUpload(file); }} /></label></div> : <div className="library-empty"><Film size={22} /><div><strong>Your next story starts here.</strong><span>Upload a video to see it in your studio.</span></div></div>}
          </section>
          <div className="home-footer"><span><WandSparkles size={15} /> MADE FOR THE WAY YOU CREATE</span><span>Speak. Edit. Publish. <Sparkles size={13} /></span></div>
        </div>
      </div>
    </main>
  );
}
