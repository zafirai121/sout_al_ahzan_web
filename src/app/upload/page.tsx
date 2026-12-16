"use client";

import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import AuthModal from '@/components/AuthModal';
import { supabase } from '@/lib/supabase';
import { storeSmallCopy } from '@/utils/image';
import { Image, Upload } from 'lucide-react';
import { guessCategory } from '@/utils/categories';

export default function UploadPage() {
  const { user, loading: authLoading } = useAuth();
  const [showAuthModal, setShowAuthModal] = useState(false);

  const [title, setTitle] = useState("");
  const [reciterName, setReciterName] = useState("");
  const [description, setDescription] = useState("");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const audioInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // The chosen cover, shown before it is sent (one address for it, let go once replaced)
  const coverPreview = useMemo(() => (coverFile ? URL.createObjectURL(coverFile) : ''), [coverFile]);
  useEffect(() => () => { if (coverPreview) URL.revokeObjectURL(coverPreview); }, [coverPreview]);

  // The site's own sidebar, top bar and player are around this page already
  if (authLoading) {
    return <div className="content-inner upload-gate"><p>جارٍ التحقق من تسجيل الدخول…</p></div>;
  }

  if (!user) {
    return (
      <div className="content-inner upload-gate">
        <Upload size={40} aria-hidden="true" />
        <h1>رفع مقطع صوتي</h1>
        <p>سجّل الدخول لترفع قصائدك وإصداراتك إلى صوت الأحزان.</p>
        <button type="button" className="btn-gold" onClick={() => setShowAuthModal(true)}>سجّل الدخول</button>
        {showAuthModal && <AuthModal onClose={() => setShowAuthModal(false)} />}
      </div>
    );
  }

  const handleAudioDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.type.startsWith('audio/')) {
        setAudioFile(file);
      } else {
        setErrorMsg('يرجى اختيار ملف صوتي فقط.');
      }
    }
  };

  const handleCoverDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.type.startsWith('image/')) {
        setCoverFile(file);
      } else {
        setErrorMsg('يرجى اختيار صورة فقط للغلاف.');
      }
    }
  };

  // Uploads go to Cloudflare R2 through functions/api/upload.js, which checks
  // the Supabase session and returns the public soutalahzan.com URL.
  const uploadToR2 = async (kind: 'audio' | 'image', file: File) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.');

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const res = await fetch(`/api/upload?kind=${kind}&ext=${encodeURIComponent(ext)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || (kind === 'audio' ? 'audio/mpeg' : 'image/jpeg'),
        Authorization: `Bearer ${session.access_token}`,
      },
      body: file,
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok || !result.url) {
      throw new Error(res.status === 413 ? 'الملف كبير جداً.' : result.error || `فشل الرفع (${res.status})`);
    }
    return result.url as string;
  };

  // Reads the file's length locally (no upload needed); "0:00" if unreadable.
  // Same "m:ss" / "h:mm:ss" format the Flutter app stores.
  const getAudioDuration = (file: File) => new Promise<string>(resolve => {
    const audio = document.createElement('audio');
    const url = URL.createObjectURL(file);
    const done = (value: string) => { URL.revokeObjectURL(url); resolve(value); };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      const total = Math.round(audio.duration);
      if (!Number.isFinite(total) || total <= 0) return done('0:00');
      const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = String(total % 60).padStart(2, '0');
      done(h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`);
    };
    audio.onerror = () => done('0:00');
    audio.src = url;
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setStatusMsg("");
    
    if (!title || !reciterName || !audioFile) {
      setErrorMsg("يرجى تعبئة الحقول المطلوبة (العنوان، الرادود، والملف الصوتي).");
      return;
    }

    setIsUploading(true);
    setUploadProgress(10);
    setStatusMsg("جاري رفع الملف الصوتي...");

    try {
      // 1. Upload Audio
      const duration = await getAudioDuration(audioFile);
      const audioUrl = await uploadToR2('audio', audioFile);
      setUploadProgress(50);

      // 2. Upload Cover (if exists)
      let coverUrl = null;
      if (coverFile) {
        setStatusMsg("جاري رفع صورة الغلاف...");
        coverUrl = await uploadToR2('image', coverFile);
        const { data: { session } } = await supabase.auth.getSession();
        if (session) await storeSmallCopy(coverFile, coverUrl, session.access_token);
      }
      setUploadProgress(75);

      // 3. Insert into Database
      setStatusMsg("جاري حفظ البيانات...");
      
      const dbFileName = `${reciterName.trim()} - ${title.trim()}.mp3`;
      // No cover: none saved (every app shows its placeholder, not a stock photo)
      const finalImageUrl = coverUrl || '';

      const { data: saved, error: dbError } = await supabase.from('audio_library').insert([
        {
          file_name: dbFileName,
          title: title.trim(),
          reciter_name: reciterName.trim(),
          file_url: audioUrl,
          image_url: finalImageUrl,
          lyrics: description,
          user_id: user.id,
          duration,
          status: 'public',
          category: guessCategory(title)
        }
      ]).select('id');

      if (dbError) {
        console.error("DB Insert Error:", dbError);
        throw new Error(dbError.message || JSON.stringify(dbError));
      }

      // Onto its reciter's page, made for a reciter new to the library
      // (functions/api/link-reciter.js); the scheduled run catches a miss
      const trackId = saved?.[0]?.id;
      const { data: { session: now } } = await supabase.auth.getSession();
      if (trackId && now) {
        await fetch('/api/link-reciter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${now.access_token}` },
          body: JSON.stringify({ ids: [trackId] }),
        }).catch(() => {});
      }

      setUploadProgress(100);
      setStatusMsg("تم رفع المقطع بنجاح!");
      setIsSuccess(true);
      
      // Reset form after a delay
      setTimeout(() => {
        setTitle("");
        setReciterName("");
        setDescription("");
        setAudioFile(null);
        setCoverFile(null);
        setIsUploading(false);
        setUploadProgress(0);
        setIsSuccess(false);
        setStatusMsg("");
      }, 3000);

    } catch (err: any) {
      console.error(err);
      setErrorMsg(err.message || "حدث خطأ غير معروف أثناء الرفع.");
      setStatusMsg("");
      setUploadProgress(0);
      setIsUploading(false);
    }
  };

  return (
    <div className="content-inner">
        <div style={{ maxWidth: '800px', margin: '0 auto', color: '#fff', width: '100%' }}>
          <h1 style={{ fontSize: '36px', fontWeight: 800, marginBottom: '8px', color: 'var(--text-bright)' }}>رفع مقطع صوتي</h1>
          <p style={{ color: '#b3b3b3', marginBottom: '32px' }}>شارك قصائدك وإصداراتك مع مستمعي صوت الأحزان.</p>

          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '24px', backgroundColor: '#181818', padding: '32px', borderRadius: '16px' }}>
            
            {/* Audio File Dropzone */}
            <div 
              onDragOver={(e) => e.preventDefault()} 
              onDrop={handleAudioDrop}
              onClick={() => audioInputRef.current?.click()}
              style={{ border: '2px dashed #333', padding: '40px', textAlign: 'center', borderRadius: '12px', cursor: 'pointer', transition: 'border-color 0.2s' }}
              onMouseEnter={(e) => e.currentTarget.style.borderColor = 'var(--primary)'}
              onMouseLeave={(e) => e.currentTarget.style.borderColor = '#333'}
            >
              <input 
                type="file" 
                accept="audio/*" 
                ref={audioInputRef} 
                style={{ display: 'none' }} 
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) setAudioFile(e.target.files[0]);
                }}
              />
              <Upload size={48} color="#b3b3b3" style={{ marginBottom: '16px' }} />
              {audioFile ? (
                <div style={{ color: 'var(--primary)', fontWeight: 'bold' }}>تم اختيار الملف: {audioFile.name}</div>
              ) : (
                <div style={{ color: '#b3b3b3' }}>
                  <span style={{ color: '#fff', fontWeight: 'bold' }}>اضغط لاختيار ملف صوتي</span> أو قم بسحبه وإفلاته هنا<br/>
                  <span style={{ fontSize: '12px', marginTop: '8px', display: 'inline-block' }}>صيغ مدعومة: MP3, WAV (الحد الأقصى 50MB)</span>
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#b3b3b3', fontSize: '14px' }}>العنوان *</label>
                <input 
                  type="text" 
                  required 
                  value={title} 
                  onChange={(e) => setTitle(e.target.value)} 
                  disabled={isUploading}
                  style={{ width: '100%', padding: '14px', borderRadius: '8px', border: '1px solid #333', background: '#222', color: '#fff', fontSize: '16px' }} 
                  placeholder="مثال: قصيدة يا حسين"
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#b3b3b3', fontSize: '14px' }}>الرادود / المنشد *</label>
                <input 
                  type="text" 
                  required 
                  value={reciterName} 
                  onChange={(e) => setReciterName(e.target.value)} 
                  disabled={isUploading}
                  style={{ width: '100%', padding: '14px', borderRadius: '8px', border: '1px solid #333', background: '#222', color: '#fff', fontSize: '16px' }} 
                  placeholder="مثال: باسم الكربلائي"
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 200px', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#b3b3b3', fontSize: '14px' }}>الوصف / كلمات القصيدة</label>
                <textarea 
                  value={description} 
                  onChange={(e) => setDescription(e.target.value)} 
                  disabled={isUploading}
                  rows={5}
                  style={{ width: '100%', padding: '14px', borderRadius: '8px', border: '1px solid #333', background: '#222', color: '#fff', fontSize: '16px', resize: 'none' }} 
                  placeholder="اكتب وصفاً أو كلمات القصيدة هنا..."
                />
              </div>

              {/* Cover File Dropzone */}
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: '#b3b3b3', fontSize: '14px' }}>صورة الغلاف (اختياري)</label>
                <div 
                  onDragOver={(e) => e.preventDefault()} 
                  onDrop={handleCoverDrop}
                  onClick={() => coverInputRef.current?.click()}
                  style={{ height: '140px', border: '2px dashed #333', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', borderRadius: '12px', cursor: 'pointer', transition: 'border-color 0.2s', overflow: 'hidden' }}
                  onMouseEnter={(e) => e.currentTarget.style.borderColor = 'var(--primary)'}
                  onMouseLeave={(e) => e.currentTarget.style.borderColor = '#333'}
                >
                  <input 
                    type="file" 
                    accept="image/*" 
                    ref={coverInputRef} 
                    style={{ display: 'none' }} 
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) setCoverFile(e.target.files[0]);
                    }}
                  />
                  {coverFile ? (
                    <img src={coverPreview} alt="الغلاف المختار" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <>
                      <Image size={24} color="#b3b3b3" style={{ marginBottom: '8px' }} />
                      <span style={{ fontSize: '12px', color: '#b3b3b3' }}>اختر صورة</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {errorMsg && (
              <div style={{ backgroundColor: 'rgba(226, 33, 52, 0.1)', color: '#e22134', padding: '12px', borderRadius: '8px', fontSize: '14px', border: '1px solid #e22134' }}>
                {errorMsg}
              </div>
            )}

            {isSuccess && (
              <div style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)', padding: '12px', borderRadius: '8px', fontSize: '14px', border: '1px solid var(--primary)', fontWeight: 'bold' }}>
                تم رفع المقطع بنجاح! شكراً لمساهمتك.
              </div>
            )}

            {isUploading && (
              <div style={{ width: '100%', backgroundColor: '#333', borderRadius: '8px', overflow: 'hidden', height: '6px', marginTop: '8px' }}>
                <div style={{ width: `${uploadProgress}%`, background: 'var(--gold-gradient)', height: '100%', transition: 'width 0.3s ease' }}></div>
              </div>
            )}
            
            {statusMsg && (
              <div style={{ fontSize: '12px', color: '#b3b3b3', textAlign: 'center' }}>{statusMsg}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px' }}>
              <button
                type="submit"
                className="btn-gold"
                disabled={isUploading || !audioFile}
                style={{ padding: '0 40px', height: '52px', fontSize: '16px', opacity: (isUploading || !audioFile) ? 0.5 : 1, cursor: (isUploading || !audioFile) ? 'not-allowed' : 'pointer' }}
              >
                {isUploading ? 'جاري الرفع...' : 'رفع المقطع الآن'}
              </button>
            </div>
          </form>
        </div>
    </div>
  );
}
