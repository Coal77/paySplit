import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Upload, ShieldCheck, CheckCircle2, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AlertBanner, LoadingState, StatusBadge } from '../../components/UI.jsx';

export function KycPage() {
    const { user, refreshUser } = useAuth();
    const [statusData, setStatusData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    // Step 1: profile if incomplete
    const [country, setCountry] = useState(user?.country || 'NG');
    const [phoneNumber, setPhoneNumber] = useState(user?.phoneNumber || '');
    const [savingProfile, setSavingProfile] = useState(false);

    // Step 2: identity form
    const [idType, setIdType] = useState('bvn');
    const [idNumber, setIdNumber] = useState('');
    const [dateOfBirth, setDateOfBirth] = useState('');
    const [address, setAddress] = useState('');
    const [submittingId, setSubmittingId] = useState(false);

    // Step 3: liveness webcam / upload
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const [cameraActive, setCameraActive] = useState(false);
    const [selfieDataUri, setSelfieDataUri] = useState('');
    const [submittingLiveness, setSubmittingLiveness] = useState(false);

    const loadStatus = useCallback(async () => {
        setLoading(true);
        try {
            const res = await apiFetch('/kyc/status');
            setStatusData(res.data);
            const flow = res.data.requirements?.flow;
            if (flow === 'nigeria') {
                setIdType((prev) => (['bvn', 'nin'].includes(prev) ? prev : 'bvn'));
            } else if (flow === 'international') {
                setIdType((prev) =>
                    ['passport', 'national_id', 'drivers_license'].includes(prev) ? prev : 'passport'
                );
            }
        } catch (err) {
            setError(err.message || 'Unable to load KYC status.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadStatus();
        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach((t) => t.stop());
            }
        };
    }, [loadStatus]);

    async function handleProfileSave(e) {
        e.preventDefault();
        setError('');
        setSuccess('');
        setSavingProfile(true);
        try {
            await apiFetch('/profile', {
                method: 'PATCH',
                body: { country, phoneNumber },
            });
            await refreshUser();
            await loadStatus();
            setSuccess('Profile saved! Proceed to identity verification below.');
        } catch (err) {
            setError(err.message || 'Could not save profile.');
        } finally {
            setSavingProfile(false);
        }
    }

    async function handleIdentitySubmit(e) {
        e.preventDefault();
        setError('');
        setSuccess('');
        setSubmittingId(true);
        try {
            const isNigeria = statusData?.requirements?.flow === 'nigeria';
            const body = isNigeria
                ? { idType, idNumber: idNumber.trim() }
                : { idType, idNumber: idNumber.trim(), dateOfBirth, address: address.trim() };

            const res = await apiFetch('/kyc/identity', { method: 'POST', body });
            setSuccess(res.message || 'Identity verified! Complete the liveness check next.');
            await Promise.all([refreshUser(), loadStatus()]);
        } catch (err) {
            setError(err.message || 'Identity verification failed.');
            await loadStatus();
        } finally {
            setSubmittingId(false);
        }
    }

    useEffect(() => {
        if (cameraActive && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(() => {});
        }
    }, [cameraActive]);

    async function startCamera() {
        setError('');
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
            });
            streamRef.current = stream;
            setCameraActive(true);
        } catch {
            setError(
                'Camera permission denied or unavailable. You can upload a clear selfie image instead.'
            );
        }
    }

    function stopCamera() {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
        }
        setCameraActive(false);
    }

    function captureFrameFromVideo() {
        const video = videoRef.current;
        if (!video) return null;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.85);
    }

    function capturePhoto() {
        const dataUri = captureFrameFromVideo();
        if (!dataUri) {
            setError('Webcam stream is not ready yet. Wait a moment and try again.');
            return;
        }
        setSelfieDataUri(dataUri);
        stopCamera();
    }

    function handleFileUpload(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        setError('');
        const reader = new FileReader();
        reader.onload = () => {
            const rawResult = String(reader.result || '');
            // Compress & normalize uploaded photos to JPEG <= 1024px so large phone photos always fit under 4MB.
            const img = new Image();
            img.onload = () => {
                const maxDim = 1024;
                const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                setSelfieDataUri(canvas.toDataURL('image/jpeg', 0.85));
                stopCamera();
            };
            img.onerror = () => {
                // Fallback to raw data URI if browser can't decode into canvas
                setSelfieDataUri(rawResult);
                stopCamera();
            };
            img.src = rawResult;
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    }

    async function handleLivenessSubmit(e) {
        e.preventDefault();
        let imageToSubmit = selfieDataUri;
        if (!imageToSubmit && cameraActive) {
            imageToSubmit = captureFrameFromVideo();
            if (imageToSubmit) {
                setSelfieDataUri(imageToSubmit);
                stopCamera();
            }
        }
        if (!imageToSubmit) {
            setError('Open your webcam or upload a selfie image first.');
            return;
        }
        setError('');
        setSuccess('');
        setSubmittingLiveness(true);
        try {
            const res = await apiFetch('/kyc/liveness', {
                method: 'POST',
                body: { image: imageToSubmit },
            });
            setSuccess(res.message || 'Liveness verification succeeded!');
            setSelfieDataUri('');
            await Promise.all([refreshUser(), loadStatus()]);
        } catch (err) {
            setError(err.message || 'Liveness verification failed.');
            await Promise.all([refreshUser(), loadStatus()]);
        } finally {
            setSubmittingLiveness(false);
        }
    }

    if (loading && !statusData) {
        return <LoadingState label="Loading KYC verification status..." />;
    }

    const sub = statusData?.submission;
    const isNigeria = statusData?.requirements?.flow === 'nigeria';
    const readyForLiveness =
        statusData?.profileCompleted &&
        sub?.identityStatus === 'verified' &&
        statusData?.kycStatus !== 'approved' &&
        statusData?.kycStatus !== 'pending_review';

    return (
        <div className="stack-md" style={{ gap: 20 }}>
            <div className="row-between">
                <div>
                    <h1 style={{ fontSize: 26 }}>Identity Verification (KYC)</h1>
                    <p className="muted" style={{ fontSize: 14, marginTop: 2 }}>
                        Powered by Dojah sandbox. Required before provisioning your salary account
                        or executing split rules.
                    </p>
                </div>
                <StatusBadge status={statusData?.kycStatus} />
            </div>

            {success && <AlertBanner tone="success">{success}</AlertBanner>}
            {error && <AlertBanner tone="danger">{error}</AlertBanner>}

            <AlertBanner
                tone={
                    statusData?.kycStatus === 'approved'
                        ? 'success'
                        : statusData?.kycStatus === 'action_required'
                          ? 'danger'
                          : 'info'
                }
                title="Current Verification Status"
            >
                {statusData?.nextStep}
                {sub && (
                    <div style={{ marginTop: 6, fontSize: 12.5 }}>
                        Latest Submission: <strong>{sub.idType.toUpperCase()}</strong> ({sub.maskedId})
                        {' · '}Identity: <strong>{sub.identityStatus}</strong>
                        {' · '}Liveness: <strong>{sub.livenessStatus}</strong>
                        {sub.failureReason && (
                            <div style={{ marginTop: 4 }}>
                                <strong>Failure reason:</strong> {sub.failureReason}
                            </div>
                        )}
                    </div>
                )}
            </AlertBanner>

            {statusData?.kycStatus === 'approved' ? (
                <div className="card" style={{ textAlign: 'center', padding: 40 }}>
                    <CheckCircle2 size={44} color="#067647" style={{ marginBottom: 12 }} />
                    <h2 style={{ fontSize: 22 }}>You are verified!</h2>
                    <p className="muted" style={{ maxWidth: 440, margin: '8px auto 20px' }}>
                        Your identity and liveness checks passed. You can now provision your
                        dedicated salary collection account and activate split rules.
                    </p>
                    <Link to="/dashboard" className="btn btn-brand">
                        Go to Dashboard
                    </Link>
                </div>
            ) : statusData?.kycStatus === 'pending_review' ? (
                <div className="card" style={{ textAlign: 'center', padding: 40 }}>
                    <ShieldCheck size={44} color="#33a7f5" style={{ marginBottom: 12 }} />
                    <h2 style={{ fontSize: 22 }}>Pending Manual Review</h2>
                    <p className="muted" style={{ maxWidth: 460, margin: '8px auto 0' }}>
                        Your liveness check passed and your international identity documents are
                        queued for administrator review. You can still configure wallets,
                        beneficiaries, and draft split rules in the meantime.
                    </p>
                </div>
            ) : !statusData?.profileCompleted ? (
                <div className="card">
                    <h3 style={{ fontSize: 18, marginBottom: 6 }}>
                        Step 1 of 3 — Country & Phone Setup
                    </h3>
                    <p className="muted" style={{ fontSize: 13.5, marginBottom: 18 }}>
                        Tell us your country so PaySplit applies the right verification path.
                    </p>
                    <form className="form-stack" onSubmit={handleProfileSave}>
                        <div className="form-row">
                            <div className="field">
                                <label htmlFor="kyc-country">Country</label>
                                <select
                                    id="kyc-country"
                                    className="select"
                                    value={country}
                                    onChange={(e) => setCountry(e.target.value)}
                                >
                                    <option value="NG">Nigeria (NG) — BVN / NIN</option>
                                    <option value="GB">United Kingdom (GB)</option>
                                    <option value="US">United States (US)</option>
                                    <option value="GH">Ghana (GH)</option>
                                    <option value="KE">Kenya (KE)</option>
                                </select>
                            </div>
                            <div className="field">
                                <label htmlFor="kyc-phone">Phone Number</label>
                                <input
                                    id="kyc-phone"
                                    className="input"
                                    placeholder={country === 'NG' ? '08012345678' : '+447911123456'}
                                    value={phoneNumber}
                                    onChange={(e) => setPhoneNumber(e.target.value)}
                                    required
                                />
                            </div>
                        </div>
                        <div>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={savingProfile}
                            >
                                {savingProfile ? 'Saving...' : 'Save & Continue'}
                            </button>
                        </div>
                    </form>
                </div>
            ) : !readyForLiveness ? (
                <div className="card">
                    <h3 style={{ fontSize: 18, marginBottom: 6 }}>
                        Step 2 of 3 — {isNigeria ? 'Nigeria Identity (BVN or NIN)' : 'International Identity'}
                    </h3>
                    <p className="muted" style={{ fontSize: 13.5, marginBottom: 18 }}>
                        {isNigeria
                            ? 'Select either BVN or NIN (you only need one). Sandbox test BVN: 22222222222 · Test NIN: 70123456789.'
                            : 'Submit your government-issued ID details. Sensitive numbers are hashed and masked.'}
                    </p>

                    <form className="form-stack" onSubmit={handleIdentitySubmit}>
                        <div className="form-row">
                            <div className="field">
                                <label htmlFor="id-type">ID Type</label>
                                <select
                                    id="id-type"
                                    className="select"
                                    value={idType}
                                    onChange={(e) => setIdType(e.target.value)}
                                >
                                    {(statusData?.requirements?.allowedIdTypes || []).map((t) => (
                                        <option key={t} value={t}>
                                            {t.replace(/_/g, ' ').toUpperCase()}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="field">
                                <label htmlFor="id-number">
                                    {isNigeria ? `${idType.toUpperCase()} (11 digits)` : 'Document Number'}
                                </label>
                                <input
                                    id="id-number"
                                    className="input mono"
                                    placeholder={
                                        idType === 'bvn'
                                            ? '22222222222'
                                            : idType === 'nin'
                                              ? '70123456789'
                                              : 'Document number'
                                    }
                                    value={idNumber}
                                    onChange={(e) => setIdNumber(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        {!isNigeria && (
                            <div className="form-row">
                                <div className="field">
                                    <label htmlFor="intl-dob">Date of Birth</label>
                                    <input
                                        id="intl-dob"
                                        type="date"
                                        className="input"
                                        value={dateOfBirth}
                                        onChange={(e) => setDateOfBirth(e.target.value)}
                                        required
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="intl-address">Residential Address</label>
                                    <input
                                        id="intl-address"
                                        className="input"
                                        placeholder="221B Baker Street, London"
                                        value={address}
                                        onChange={(e) => setAddress(e.target.value)}
                                        required
                                    />
                                </div>
                            </div>
                        )}

                        <div>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={submittingId}
                            >
                                {submittingId ? 'Verifying with Dojah...' : 'Verify Identity'}
                            </button>
                        </div>
                    </form>
                </div>
            ) : (
                <div className="card">
                    <h3 style={{ fontSize: 18, marginBottom: 6 }}>
                        Step 3 of 3 — Liveness Verification
                    </h3>
                    <p className="muted" style={{ fontSize: 13.5, marginBottom: 18 }}>
                        Your identity ({sub?.idType?.toUpperCase()} {sub?.maskedId}) is verified.
                        Take a live selfie or upload a clear photo to complete liveness check via
                        Dojah.
                    </p>

                    <form className="form-stack" onSubmit={handleLivenessSubmit}>
                        <div className="row" style={{ flexWrap: 'wrap' }}>
                            {!cameraActive ? (
                                <button
                                    type="button"
                                    className="btn btn-secondary"
                                    onClick={startCamera}
                                >
                                    <Camera size={16} /> Open Webcam
                                </button>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        className="btn btn-brand"
                                        onClick={capturePhoto}
                                    >
                                        <Camera size={16} /> Capture Selfie
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn-ghost"
                                        onClick={stopCamera}
                                    >
                                        Cancel Camera
                                    </button>
                                </>
                            )}

                            <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                                <Upload size={16} /> Upload Selfie Image
                                <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    onChange={handleFileUpload}
                                    style={{ display: 'none' }}
                                />
                            </label>
                        </div>

                        {cameraActive && (
                            <video
                                ref={videoRef}
                                autoPlay
                                playsInline
                                muted
                                style={{
                                    width: '100%',
                                    maxWidth: 420,
                                    borderRadius: 14,
                                    border: '1px solid var(--border-default)',
                                    background: '#000',
                                }}
                            />
                        )}

                        {selfieDataUri && (
                            <div className="stack-sm">
                                <span style={{ fontSize: 13, fontWeight: 600 }}>Selfie preview</span>
                                <img
                                    src={selfieDataUri}
                                    alt="Captured selfie preview"
                                    style={{
                                        width: 220,
                                        height: 220,
                                        objectFit: 'cover',
                                        borderRadius: 14,
                                        border: '1px solid var(--border-default)',
                                    }}
                                />
                            </div>
                        )}

                        <div className="row">
                            <button
                                type="submit"
                                className="btn btn-brand"
                                disabled={submittingLiveness || (!selfieDataUri && !cameraActive)}
                            >
                                <RefreshCw size={15} />
                                {submittingLiveness
                                    ? 'Checking liveness...'
                                    : cameraActive && !selfieDataUri
                                      ? 'Capture & Submit Liveness'
                                      : 'Submit Liveness Check'}
                            </button>
                            {!selfieDataUri && !cameraActive && (
                                <span className="muted" style={{ fontSize: 12.5 }}>
                                    Open webcam or upload a selfie to enable submission.
                                </span>
                            )}
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
