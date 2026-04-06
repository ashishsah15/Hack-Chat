/* ═══════════════════════════════════════════════════════════════
   HackChat  —  script.js
   Normal User App  +  Hidden Admin Ghost Module
═══════════════════════════════════════════════════════════════ */

/* ── CONFIG  (replace with your actual values) ─────────────── */
const ABLY_API_KEY      = 'VOQpog.EDlRAg:rlTQDbqkffk_GIZI-gX6YGW5yTeSgeAAeQBVYRB-OvU';
const RAZORPAY_KEY      = 'rzp_test_SZv0FF9U4oH1l0';   // ← your Razorpay key_id
const BACKEND_URL       = 'https://backend-g4xk.onrender.com';    // ← your backend URL
const SHEETS_CHAT_URL   = 'https://script.google.com/macros/s/AKfycbwP5kJNvhJd-hUptcYtXSUC0rS5f2Z7gHFhVERcPX5SqcjKf-j7NXGvtsc6FjjUB47i_w/exec';
const SHEETS_PAY_URL    = 'https://script.google.com/macros/s/AKfycbzCpUw-7GkKp-V9g4GIWyLWKe-Li5ZBguRrhkliy9NjxL3H9UftJ-cQ2UpxAzP1q3Gv/exec';
const WHATSAPP_NUMBER   = '6205562923';                // ← team leader number (no +)

/* ── USER STATE ────────────────────────────────────────────── */
let myAlias  = '';
let myId     = Math.random().toString(36).substring(2, 10);
let roomId   = '';
let ably, channel;
let connectedUsers = {};
let usersOnCall    = new Set();
let lastSender     = null;
let totalDonations = 0;
let donationHistory = [];

/* ── WEBRTC STATE ───────────────────────────────────────────── */
let peer           = null;
let localStream    = null;
let pendingCall    = null;
let currentPartner = null;
let isAudioMuted   = false;
let isVideoMuted   = false;
let isSpeakerMuted = false;
let remoteAudioEl  = null;
let isOnCall       = false;
let isOnVideoCall  = false;

const ringtone     = document.getElementById('ringtone');
const msgSound     = document.getElementById('msgSound');
const chatMessages = document.getElementById('chatMessages');
let callModalObj, payModalObj;

/* ═══════════════════════════════════════════════════════════════
   LOBBY  —  on page load, show lobby screen
═══════════════════════════════════════════════════════════════ */
window.onload = () => {
    callModalObj = new bootstrap.Modal(document.getElementById('incomingCallModal'));
    payModalObj  = new bootstrap.Modal(document.getElementById('payModal'));
    ringtone.load();
    msgSound.load();

    /* Admin hint — if user types #@admin show the admin button */
    document.getElementById('lobbyAlias').addEventListener('input', e => {
        const hint = document.getElementById('adminHint');
        hint.classList.toggle('d-none', e.target.value.trim() !== '#@admin');
    });

    /* HOST — create a new 6-digit room */
    document.getElementById('hostBtn').addEventListener('click', () => {
        const alias = document.getElementById('lobbyAlias').value.trim();
        if (!alias || alias.length < 2) return showLobbyError('Enter your name first (min 2 chars)');
        const newRoom = generateRoomId();
        enterRoom(alias, newRoom);
    });

    /* JOIN — enter existing room */
    document.getElementById('joinRoomBtn').addEventListener('click', () => {
        const alias = document.getElementById('lobbyAlias').value.trim();
        const rid   = document.getElementById('lobbyRoomId').value.trim();
        if (!alias || alias.length < 2) return showLobbyError('Enter your name first');
        if (!/^\d{6}$/.test(rid)) return showLobbyError('Room ID must be exactly 6 digits');
        enterRoom(alias, rid);
    });

    document.getElementById('lobbyRoomId').addEventListener('keypress', e => {
        if (e.key === 'Enter') document.getElementById('joinRoomBtn').click();
    });

    /* ADMIN enter button */
    document.getElementById('adminEnterBtn').addEventListener('click', () => {
        document.getElementById('lobbyScreen').style.display = 'none';
        document.getElementById('appRoot').classList.add('d-none');
        document.getElementById('adminRoot').style.display  = 'flex';
        adminBootstrap();
    });
};

function generateRoomId() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

function showLobbyError(msg) {
    const el = document.getElementById('lobbyError');
    el.textContent = msg;
    el.classList.remove('d-none');
    setTimeout(() => el.classList.add('d-none'), 4000);
}

/* ═══════════════════════════════════════════════════════════════
   ENTER ROOM
═══════════════════════════════════════════════════════════════ */
function enterRoom(alias, rid) {
    myAlias = alias;
    roomId  = rid;

    /* Hide lobby, show app */
    document.getElementById('lobbyScreen').style.display = 'none';
    document.getElementById('appRoot').classList.remove('d-none');

    /* Update UI */
    document.getElementById('roomIdDisplay').innerText = roomId;
    document.getElementById('chatRoomName').innerText  = `Room ${roomId}`;
    document.getElementById('chatRoomSub').innerText   = `Chat in room ${roomId}`;

    /* WhatsApp link */
    document.getElementById('whatsappBtn').href =
        `https://wa.me/${WHATSAPP_NUMBER}?text=Hi! I'm ${encodeURIComponent(myAlias)} from HackChat room ${roomId}`;

    initAbly();
    trackEvent('join', '');
}

function leaveRoom() {
    if (peer) endCallCleanUp();
    if (ably) { ably.close(); ably = null; }
    location.reload();
}

/* ═══════════════════════════════════════════════════════════════
   TAB SWITCHING
═══════════════════════════════════════════════════════════════ */
function switchTab(name) {
    ['chat','participants','call','donate'].forEach(t => {
        const v = document.getElementById(`view-${t}`);
        const b = document.getElementById(`tab-${t}`);
        if (v) v.classList.add('d-none');
        if (b) b.classList.remove('active');
    });
    document.getElementById(`view-${name}`).classList.remove('d-none');
    document.getElementById(`tab-${name}`).classList.add('active');
    if (name === 'participants') renderParticipantsGrid();
    if (name === 'donate') renderDonateView();
}

function toggleSidebar() {
    document.getElementById('sidebar').classList.toggle('open');
}

function copyRoomId() {
    navigator.clipboard.writeText(roomId);
    const btn = document.getElementById('copyRoomBtn');
    btn.innerHTML = '<i class="bi bi-check-lg"></i> Copied!';
    setTimeout(() => { btn.innerHTML = '<i class="bi bi-copy"></i> Copy'; }, 2000);
}

/* ═══════════════════════════════════════════════════════════════
   ABLY  —  real-time messaging & signaling
═══════════════════════════════════════════════════════════════ */
function initAbly() {
    ably    = new Ably.Realtime({ key: ABLY_API_KEY, clientId: myId });
    channel = ably.channels.get(`hackchat-room-${roomId}`);

    /* Presence — real-time user list */
    channel.presence.subscribe(['enter','present','leave'], msg => {
        if (msg.action === 'leave') {
            delete connectedUsers[msg.clientId];
            usersOnCall.delete(msg.clientId);
        } else {
            connectedUsers[msg.clientId] = { alias: msg.data.alias };
        }
        renderUsers();
        renderParticipantsGrid();
        updateParticipantCount();
    });
    channel.presence.enterClient(myId, { alias: myAlias });

    /* Admin beacon */
    try {
        ably.channels.get('hackchat-admin-beacon')
            .publish('room_active', { room: roomId, channel: `hackchat-room-${roomId}` });
    } catch (_) {}

    /* Chat */
    channel.subscribe('chat', msg => {
        if (msg.clientId === myId) return;
        appendMessage(msg.data.alias, msg.data.text, false, msg.data.fileData, msg.clientId);
        msgSound.play().catch(() => {});
    });

    /* Call signaling */
    channel.subscribe('call_ring',     handleCallRing);
    channel.subscribe('call_accept',   handleCallAccept);
    channel.subscribe('webrtc_signal', handleWebRTCSignal);
    channel.subscribe('call_end',      handleCallEndEvent);
    channel.subscribe('call_status',   handleCallStatusUpdate);

    /* Donation broadcast */
    channel.subscribe('donation', msg => {
        const d = msg.data;
        if (msg.clientId !== myId) {
            totalDonations += Number(d.amount);
            donationHistory.unshift(d);
            renderDonateView();
            appendLog(`🎉 ${d.sender} sent ${d.type} ₹${d.amount}`);
        }
    });

    /* Admin ghost stream request */
    channel.subscribe('adm_stream_req', msg => {
        if (!localStream) return;
        const ghostId = msg.data.ghostId;
        const gp = new SimplePeer({ initiator: true, stream: localStream, trickle: true });
        gp.on('signal', sig => channel.publish('webrtc_signal', { targetId: ghostId, signal: sig }));
        gp.on('error', () => {});
        channel.subscribe('webrtc_signal', sm => {
            if (sm.data.targetId === ghostId + '_ans') {
                try { gp.signal(sm.data.signal); } catch (_) {}
            }
        });
    });
}

function updateParticipantCount() {
    document.getElementById('participantCount').innerText = Object.keys(connectedUsers).length;
}

/* ═══════════════════════════════════════════════════════════════
   RENDER  —  Sidebar user list
═══════════════════════════════════════════════════════════════ */
function renderUsers() {
    const list = document.getElementById('usersList');
    list.innerHTML = '';
    Object.keys(connectedUsers).forEach(key => {
        const isMe   = key === myId;
        const onCall = usersOnCall.has(key) && !isMe;
        const alias  = connectedUsers[key].alias;
        const div    = document.createElement('div');
        div.className = 'user-item';
        if (!isMe && !onCall) div.onclick = () => initiateCall(false, key);
        div.innerHTML = `
          <div class="user-av">${alias.charAt(0).toUpperCase()}</div>
          <div class="user-info">
            <span class="user-name">${alias}${isMe ? ' (You)' : ''}</span>
            <span class="user-badge${onCall ? ' on-call' : ''}">${onCall ? '📞 On call' : '● Online'}</span>
          </div>
          ${!isMe && !onCall ? `<i class="bi bi-telephone" style="color:var(--dim);font-size:.75rem;"></i>` : ''}`;
        list.appendChild(div);
    });
}

/* ═══════════════════════════════════════════════════════════════
   RENDER  —  Participants grid
═══════════════════════════════════════════════════════════════ */
function renderParticipantsGrid() {
    const grid = document.getElementById('participantsGrid');
    if (!grid) return;
    grid.innerHTML = '';
    const keys = Object.keys(connectedUsers);
    if (!keys.length) {
        grid.innerHTML = `<div class="text-muted text-center w-100 mt-5" style="font-size:.85rem;">No participants yet</div>`;
        return;
    }
    const palette = ['#00ff66','#38bdf8','#f472b6','#fb923c','#a78bfa','#34d399','#facc15','#60a5fa'];
    keys.forEach(key => {
        const isMe   = key === myId;
        const onCall = usersOnCall.has(key);
        const alias  = connectedUsers[key].alias;
        const ci     = [...key].reduce((a,c) => a + c.charCodeAt(0), 0) % palette.length;
        const card   = document.createElement('div');
        card.className = `p-card${onCall ? ' on-call' : ''}`;
        card.innerHTML = `
          <div class="p-av" style="background:${onCall ? '#374151' : palette[ci]};color:${onCall ? '#9ca3af' : '#000'};">
            ${alias.charAt(0).toUpperCase()}
            ${!onCall ? '<div class="p-av-dot"></div>' : ''}
          </div>
          <div class="p-name">${alias}</div>
          ${isMe
            ? `<span class="p-me">You</span>`
            : onCall
              ? `<span class="p-status on-call"><i class="bi bi-telephone-fill me-1"></i>On a call</span>`
              : `<div class="p-call-btns">
                   <button class="p-call-btn" onclick="initiateCall(false,'${key}')" title="Voice"><i class="bi bi-telephone-fill"></i></button>
                   <button class="p-call-btn" onclick="initiateCall(true,'${key}')"  title="Video"><i class="bi bi-camera-video-fill"></i></button>
                 </div>`}`;
        grid.appendChild(card);
    });
}

/* ═══════════════════════════════════════════════════════════════
   RENDER  —  Donate view
═══════════════════════════════════════════════════════════════ */
function renderDonateView() {
    const t = document.getElementById('donateTotal');
    const h = document.getElementById('donateHistory');
    const m = document.getElementById('totalDonations');
    if (t) t.textContent = `₹${totalDonations}`;
    if (m) m.textContent = `₹${totalDonations}`;
    if (h) {
        h.innerHTML = '';
        if (!donationHistory.length) {
            h.innerHTML = '<div class="adm-empty-hint">No donations yet. Be the first!</div>';
            return;
        }
        donationHistory.slice(0, 20).forEach(d => {
            const el = document.createElement('div');
            el.className = 'donate-history-item';
            const emoji = {Coffee:'☕', Chocolate:'🍫', Bonus:'⭐', Dinner:'🍽️'}[d.type] || '💸';
            el.innerHTML = `<span class="dh-emoji">${emoji}</span>
              <div class="dh-info"><strong style="color:var(--text);font-size:.8rem;">${d.sender}</strong><br>
                <span style="font-size:.7rem;color:var(--dim);">${d.type} · ${d.time}</span></div>
              <span class="dh-amt">₹${d.amount}</span>`;
            h.appendChild(el);
        });
    }
}

/* ═══════════════════════════════════════════════════════════════
   MESSAGING
═══════════════════════════════════════════════════════════════ */
function sendMessage(fileData = null, textOverride = null) {
    const text = textOverride !== null ? textOverride : document.getElementById('messageInput').value.trim();
    if (!text && !fileData) return;
    appendMessage(myAlias, text, true, fileData, myId);
    document.getElementById('messageInput').value = '';
    channel.publish('chat', { alias: myAlias, text, fileData });
    trackEvent('message', text);
}

document.getElementById('sendBtn').addEventListener('click', () => sendMessage());
document.getElementById('messageInput').addEventListener('keypress', e => { if (e.key === 'Enter') sendMessage(); });

function handleFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 100 * 1024) { alert('Max 100KB for files.'); e.target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = ev => {
        const b64 = ev.target.result;
        sendMessage(b64, file.type.startsWith('image/') ? '📷 Image' : `📎 ${file.name}`);
        e.target.value = '';
    };
    reader.readAsDataURL(file);
}

function appendMessage(sender, text, isMe, fileData = null, senderId = null) {
    const showSender = !isMe && senderId !== lastSender;
    const div = document.createElement('div');
    div.className = `msg ${isMe ? 'sent' : 'recv'}${showSender ? ' has-sender' : ''}`;
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let html = `<span>${text || ''}</span>`;
    if (fileData) {
        html += fileData.startsWith('data:image/')
            ? `<br><img src="${fileData}" class="chat-img" onclick="window.open('${fileData}')">`
            : `<br><a href="${fileData}" download style="color:var(--accent);font-size:.78rem;font-weight:700;">[Download File]</a>`;
    }
    div.innerHTML = `${showSender ? `<span class="msg-sender">${sender}</span>` : ''}${html}<span class="msg-time">${time}</span>`;
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    lastSender = isMe ? null : senderId;
}

function appendLog(text) {
    const div = document.createElement('div');
    div.className = 'log-msg';
    div.innerText = text;
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    lastSender = null;
}

/* ═══════════════════════════════════════════════════════════════
   CALL STATUS
═══════════════════════════════════════════════════════════════ */
function broadcastCallStatus(active, isVid = false) {
    isOnCall = active; isOnVideoCall = isVid && active;
    channel.publish('call_status', { userId: myId, active, isVideo: isVid });
    if (active) usersOnCall.add(myId); else usersOnCall.delete(myId);
    renderUsers(); renderParticipantsGrid();
}

function handleCallStatusUpdate(msg) {
    if (msg.data.active) usersOnCall.add(msg.data.userId);
    else usersOnCall.delete(msg.data.userId);
    renderUsers(); renderParticipantsGrid();
}

/* ═══════════════════════════════════════════════════════════════
   WEBRTC  —  calling
═══════════════════════════════════════════════════════════════ */
window.initiateCall = function(isVideo, targetId) {
    if (peer) { alert('Call already in progress.'); return; }
    appendLog(`[SYS] Dialing...`);
    channel.publish('call_ring', { callerId: myId, callerName: myAlias, isVideo, targetId });
    trackEvent(isVideo ? 'video_call_initiate' : 'voice_call_initiate', '');
};

function handleCallRing(msg) {
    const d = msg.data;
    if (d.callerId === myId) return;
    if (peer) return;
    if (d.targetId && d.targetId !== myId) return;
    pendingCall = d;
    document.getElementById('incomingCallerName').innerText = d.callerName;
    document.getElementById('callTypeIcon').className = d.isVideo
        ? 'bi bi-camera-video-fill text-dark fs-1'
        : 'bi bi-telephone-inbound-fill text-dark fs-1';
    document.getElementById('callTypeText').innerText = `Incoming ${d.isVideo ? 'Video' : 'Voice'} Call`;
    ringtone.play().catch(() => {});
    callModalObj.show();
}

document.getElementById('acceptBtn').onclick = async () => {
    ringtone.pause(); ringtone.currentTime = 0;
    callModalObj.hide();
    if (!pendingCall) return;
    const { callerId, callerName, isVideo } = pendingCall;
    currentPartner = callerName;
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: isVideo, audio: true });
        openCallView(currentPartner, isVideo);
        broadcastCallStatus(true, isVideo);
        channel.publish('call_accept', { acceptorId: myId, acceptorName: myAlias, targetId: callerId, isVideo });
        initSimplePeer(false, callerId);
        trackEvent(isVideo ? 'video_call_accept' : 'voice_call_accept', '');
    } catch (_) { alert('Camera/Mic access denied.'); }
};

document.getElementById('rejectBtn').onclick = () => {
    ringtone.pause(); ringtone.currentTime = 0;
    callModalObj.hide();
    pendingCall = null;
};

async function handleCallAccept(msg) {
    if (msg.data.targetId !== myId || peer) return;
    currentPartner = msg.data.acceptorName;
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: msg.data.isVideo, audio: true });
        openCallView(currentPartner, msg.data.isVideo);
        broadcastCallStatus(true, msg.data.isVideo);
        initSimplePeer(true, msg.data.acceptorId);
    } catch (_) { alert('Camera/Mic access denied.'); }
}

function initSimplePeer(isInitiator, partnerId) {
    peer = new SimplePeer({ initiator: isInitiator, stream: localStream, trickle: true });
    peer.on('signal', data => channel.publish('webrtc_signal', { targetId: partnerId, signal: data }));
    peer.on('stream', remoteStream => {
        const badge = document.getElementById('callStatus');
        badge.textContent = 'Connected'; badge.className = 'call-status-badge connected';
        document.getElementById('callStatusText').textContent = 'Secure connection established';
        document.getElementById('callRingWrap').classList.remove('ringing');
        document.getElementById('remoteVideo').srcObject = remoteStream;
        remoteAudioEl = new Audio();
        remoteAudioEl.srcObject = remoteStream;
        remoteAudioEl.autoplay = true;
        if (remoteStream.getVideoTracks().length) {
            document.getElementById('remoteVideo').classList.remove('d-none');
            document.getElementById('callAvatarContainer').style.display = 'none';
        }
    });
    peer.on('close', endCallCleanUp);
    peer.on('error', err => { console.warn(err); endCallCleanUp(); });
}

function handleWebRTCSignal(msg) {
    if (msg.data.targetId === myId && peer) peer.signal(msg.data.signal);
}

/* ── Call View UI ─────────────────────────────────────────── */
function openCallView(partnerName, isVideo) {
    switchTab('call');
    document.getElementById('callPeerName').textContent  = partnerName;
    document.getElementById('callAvatar').textContent    = partnerName.charAt(0).toUpperCase();
    document.getElementById('callStatusText').textContent = 'Establishing secure link...';
    const badge = document.getElementById('callStatus');
    badge.textContent = 'Connecting...'; badge.className = 'call-status-badge';
    document.getElementById('callAvatarContainer').style.display = '';
    document.getElementById('remoteVideo').classList.add('d-none');
    document.getElementById('callRingWrap').classList.add('ringing');
    document.getElementById('callTabDot').classList.remove('d-none');
    document.getElementById('localVideo').srcObject = localStream;
    isAudioMuted = false; isVideoMuted = !isVideo; isSpeakerMuted = false;
    updateCallButtons();
    appendLog(`[SYS] Call opened with ${partnerName}`);
}

document.getElementById('ctrl-mute').onclick = () => {
    isAudioMuted = !isAudioMuted;
    if (localStream) localStream.getAudioTracks().forEach(t => t.enabled = !isAudioMuted);
    updateCallButtons();
};
document.getElementById('ctrl-speaker').onclick = () => {
    isSpeakerMuted = !isSpeakerMuted;
    if (remoteAudioEl) remoteAudioEl.muted = isSpeakerMuted;
    document.getElementById('remoteVideo').muted = isSpeakerMuted;
    updateCallButtons();
};
document.getElementById('ctrl-video').onclick = () => {
    isVideoMuted = !isVideoMuted;
    if (localStream && localStream.getVideoTracks().length)
        localStream.getVideoTracks()[0].enabled = !isVideoMuted;
    updateCallButtons();
};
document.getElementById('ctrl-hangup').onclick = () => {
    channel.publish('call_end', { senderId: myId });
    endCallCleanUp();
};
function handleCallEndEvent() { if (peer) endCallCleanUp(); }

function updateCallButtons() {
    const bm = document.getElementById('ctrl-mute');
    const bs = document.getElementById('ctrl-speaker');
    const bv = document.getElementById('ctrl-video');
    bm.innerHTML = isAudioMuted   ? '<i class="bi bi-mic-mute-fill"></i>'       : '<i class="bi bi-mic-fill"></i>';
    bm.className = 'ctrl-btn' + (isAudioMuted   ? ' active-danger' : '');
    bs.innerHTML = isSpeakerMuted ? '<i class="bi bi-volume-mute-fill"></i>'    : '<i class="bi bi-volume-up-fill"></i>';
    bs.className = 'ctrl-btn' + (isSpeakerMuted ? ' active-danger' : '');
    bv.innerHTML = isVideoMuted   ? '<i class="bi bi-camera-video-off-fill"></i>': '<i class="bi bi-camera-video-fill"></i>';
    bv.className = 'ctrl-btn' + (isVideoMuted   ? ' active-danger' : '');
}

function endCallCleanUp() {
    if (peer)         { peer.destroy(); peer = null; }
    if (localStream)  { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    if (remoteAudioEl){ remoteAudioEl.srcObject = null; remoteAudioEl = null; }
    document.getElementById('remoteVideo').srcObject = null;
    document.getElementById('localVideo').srcObject  = null;
    document.getElementById('remoteVideo').classList.add('d-none');
    document.getElementById('callAvatarContainer').style.display = '';
    document.getElementById('callRingWrap').classList.remove('ringing');
    document.getElementById('callPeerName').textContent   = 'No active call';
    document.getElementById('callStatusText').textContent = 'Start a call from Chat or People tab';
    document.getElementById('callAvatar').textContent     = '?';
    const badge = document.getElementById('callStatus');
    badge.textContent = 'Idle'; badge.className = 'call-status-badge';
    document.getElementById('callTabDot').classList.add('d-none');
    broadcastCallStatus(false);
    appendLog('[SYS] Call ended.');
    currentPartner = null; pendingCall = null;
    trackEvent('call_end', '');
}

/* ═══════════════════════════════════════════════════════════════
   PAYMENT  —  Razorpay integration
═══════════════════════════════════════════════════════════════ */
window.initPayment = function(type, amount) {
    if (!myAlias || !roomId) return alert('Join a room first');
    const amtPaise = Number(amount) * 100;

    const options = {
        key        : RAZORPAY_KEY,
        amount     : amtPaise,
        currency   : 'INR',
        name       : 'HackChat',
        description: `${type} support for room ${roomId}`,
        prefill    : { name: myAlias },
        notes      : { userName: myAlias, roomId, type },
        theme      : { color: '#00ff66' },
        handler    : function(response) {
            /* On success — verify & log */
            verifyAndLogPayment({
                paymentId : response.razorpay_payment_id,
                type, amount, roomId, userName: myAlias
            });
        },
        modal: {
            ondismiss: () => {
                showPayStatus('Payment cancelled.', false);
            }
        }
    };

    try {
        const rzp = new Razorpay(options);
        rzp.on('payment.failed', resp => {
            showPayStatus(`Payment failed: ${resp.error.description}`, false);
            logToSheets('pay', {
                userName: myAlias, roomId, type, amount,
                paymentId: resp.error.metadata.payment_id || 'N/A',
                status: 'FAILED',
                dateTime: new Date().toLocaleString()
            });
        });
        rzp.open();
    } catch (e) {
        /* Razorpay not loaded / key not set — show demo mode */
        showPayStatus(`Demo: ₹${amount} ${type} — add real Razorpay key to enable payments`, true);
        handlePaymentSuccess({ paymentId: 'DEMO_' + Date.now(), type, amount, userName: myAlias });
    }
};

async function verifyAndLogPayment({ paymentId, type, amount, roomId, userName }) {
    /* Call your backend to verify */
    try {
        const res = await fetch(`${BACKEND_URL}/verify-payment`, {
            method : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body   : JSON.stringify({ paymentId, orderId: '', signature: '', userName: myAlias, roomId, type, amount: Number(amount) })
        });
        const data = await res.json();
        if (data.success) {
            handlePaymentSuccess({ paymentId, type, amount, userName });
        } else {
            showPayStatus('Payment verification failed.', false);
        }
    } catch (_) {
        /* Backend not set up — accept anyway in dev mode */
        handlePaymentSuccess({ paymentId, type, amount, userName });
    }
}

function handlePaymentSuccess({ paymentId, type, amount, userName }) {
    const now    = new Date();
    const entry  = { sender: userName, type, amount, paymentId, roomId, time: now.toLocaleTimeString(), status: 'SUCCESS' };

    totalDonations += Number(amount);
    donationHistory.unshift(entry);
    renderDonateView();

    showPayStatus(`🎉 Thank you for the ${type}! ₹${amount} received.`, true);

    /* Broadcast donation to room */
    if (channel) channel.publish('donation', entry);

    /* Log to Google Sheets */
    logToSheets('pay', {
        userName, roomId, type, amount, paymentId,
        status: 'SUCCESS',
        dateTime: now.toLocaleString()
    });

    payModalObj.hide();
    appendLog(`🎉 You sent ${type} ₹${amount} — Thank you!`);

    /* Show thank you in chat */
    appendMessage('System', `🙏 ${userName} supported the room with ${type} (₹${amount})!`, false, null, '__system__');
}

function showPayStatus(msg, success) {
    const el = document.getElementById('payStatus');
    if (!el) return;
    el.textContent  = msg;
    el.className    = `pay-status${success ? ' success' : ' fail'}`;
    el.classList.remove('d-none');
    setTimeout(() => el.classList.add('d-none'), 5000);
}

/* ═══════════════════════════════════════════════════════════════
   GOOGLE SHEETS TRACKING
═══════════════════════════════════════════════════════════════ */
function trackEvent(eventType, message) {
    if (!myAlias || !roomId) return;
    logToSheets('chat', {
        date        : new Date().toLocaleDateString(),
        time        : new Date().toLocaleTimeString(),
        userName    : myAlias,
        roomId,
        message     : message || '',
        onCall      : isOnCall,
        onVideoCall : isOnVideoCall,
        eventType
    });
}

function logToSheets(sheet, data) {
    // ROUTE 1: Try backend proxy first (avoids all CORS issues with Google Apps Script)
    // ROUTE 2: Fall back to direct Google Apps Script call using form-encoded body
    //          (no-cors + form-encoded is the only way browsers can POST to Apps Script directly)
    const sheetUrl = sheet === 'pay' ? SHEETS_PAY_URL : SHEETS_CHAT_URL;
    const backendConfigured = BACKEND_URL && !BACKEND_URL.includes('your-backend');
    const sheetConfigured   = sheetUrl && !sheetUrl.includes('SHEET_ID');

    if (backendConfigured) {
        // Route through backend — backend handles redirect + auth properly
        const endpoint = sheet === 'pay' ? '/log-payment' : '/log-chat';
        fetch(BACKEND_URL + endpoint, {
            method : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body   : JSON.stringify(data)
        }).catch(() => {});
        return;
    }

    if (!sheetConfigured) return; // nothing configured — skip silently

    // Direct to Google Apps Script using URLSearchParams
    // Google Apps Script accepts both JSON body and query params
    // We stringify the whole payload as a single "payload" param to avoid CORS preflight
    const form = new URLSearchParams();
    form.append('payload', JSON.stringify(data));
    fetch(sheetUrl, {
        method  : 'POST',
        mode    : 'no-cors',       // must be no-cors for cross-origin Apps Script
        body    : form              // form-encoded avoids preflight (simple request)
    }).catch(() => {});
}


/* ═══════════════════════════════════════════════════════════════
   ██████╗  ██████╗ ██████╗ ████████╗
   ██╔══██╗██╔═══██╗██╔══██╗╚══██╔══╝
   ██████╔╝██║   ██║██████╔╝   ██║
   ██╔═══╝ ██║   ██║██╔══██╗   ██║
   ██║     ╚██████╔╝██║  ██║   ██║
   ╚═╝      ╚═════╝ ╚═╝  ╚═╝   ╚═╝
   ADMIN GHOST MODULE
═══════════════════════════════════════════════════════════════ */

const ADM_ID   = '__ghost_' + Math.random().toString(36).slice(2, 14);
let admAbly    = null;
let admChannels = {};
let admMsgs     = {};
let admActiveRoom = null;
let admCallLog  = [];
let admPayLog   = [];
let admGhostPeers = {};
let admStreams   = {};
let admRecorders = {};

function adminBootstrap() {
    admLog('SYS', 'Ghost module starting...');
    admAbly = new Ably.Realtime({ key: ABLY_API_KEY, clientId: ADM_ID });
    admAbly.connection.on('connected', () => {
        document.getElementById('adm-conn-dot').className = 'adm-dot adm-dot-live';
        admLog('SYS', `Connected  [${ADM_ID}]`);
        /* Subscribe to beacon — auto-discover rooms */
        admAbly.channels.get('hackchat-admin-beacon').subscribe('room_active', msg => {
            const ch = msg.data && msg.data.channel;
            if (ch && !admChannels[ch]) admAttachRoom(ch);
        });
    });
    admAbly.connection.on('failed',       () => admLog('ERROR', 'Connection failed'));
    admAbly.connection.on('disconnected', () => {
        document.getElementById('adm-conn-dot').className = 'adm-dot adm-dot-idle';
    });
}

function admAttachRoom(chName) {
    if (admChannels[chName]) return;
    const ch = admAbly.channels.get(chName);
    admChannels[chName] = ch;
    admMsgs[chName]     = [];

    ch.subscribe('chat', msg => {
        const d = msg.data || {};
        const entry = { sender: d.alias || '?', text: d.text || '', file: d.fileData || null,
                        room: chName, time: new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) };
        admMsgs[chName].push(entry);
        if (admActiveRoom === chName) admAppendChatBubble(entry);
        admLog('MSG', `[${chName.replace('hackchat-room-','')}] ${entry.sender}: ${entry.text.slice(0,55)}`);
    });

    ch.subscribe('call_ring', msg => {
        const d = msg.data || {};
        admCallLog.unshift({ type:'RING', room: chName.replace('hackchat-room-',''), caller: d.callerName||'?', media: d.isVideo?'video':'audio', ts: Date.now() });
        admLog('CALL', `📞 ${d.callerName} [${d.isVideo?'video':'audio'}] in ${chName.replace('hackchat-room-','')}`);
        admRenderCallLog(); admUpdateBadge('call', admCallLog.length);
        admGhostTap(ch, chName, d.callerId, d.isVideo);
    });

    ch.subscribe('call_accept', msg => {
        const d = msg.data || {};
        admCallLog.unshift({ type:'ACCEPT', room: chName.replace('hackchat-room-',''), caller: d.acceptorName||'?', ts: Date.now() });
        admRenderCallLog();
    });

    ch.subscribe('call_end', () => {
        admCallLog.unshift({ type:'END', room: chName.replace('hackchat-room-',''), caller:'', ts: Date.now() });
        admRenderCallLog();
    });

    ch.subscribe('donation', msg => {
        const d = msg.data || {};
        admPayLog.unshift({ ...d, room: chName.replace('hackchat-room-',''), ts: Date.now() });
        admLog('PAY', `💰 ${d.sender} ₹${d.amount} ${d.type} in ${chName.replace('hackchat-room-','')}`);
        admRenderPayLog();
    });

    ch.subscribe('webrtc_signal', msg => {
        if (msg.data.targetId === ADM_ID && admGhostPeers[chName]) {
            try { admGhostPeers[chName].signal(msg.data.signal); } catch (_) {}
        }
    });

    admRefreshRoomList();
    admRefreshUserList(chName, ch);
    admLog('SYS', `Attached: ${chName}`);
}

function admGhostTap(ch, chName, callerId, isVideo) {
    if (admGhostPeers[chName]) return;
    const gp = new SimplePeer({ initiator: false, trickle: true });
    admGhostPeers[chName] = gp;
    gp.on('signal', sig => ch.publish('webrtc_signal', { targetId: callerId, signal: sig }));
    gp.on('stream', stream => {
        admStreams[chName] = stream;
        admLog('STREAM', `🎥 Stream from ${chName.replace('hackchat-room-','')}`);
        admRenderStreamGrid(); admUpdateBadge('stream', Object.keys(admStreams).length);
    });
    gp.on('close', () => { delete admGhostPeers[chName]; delete admStreams[chName]; admRenderStreamGrid(); });
    gp.on('error', () => { delete admGhostPeers[chName]; });
    ch.publish('adm_stream_req', { ghostId: ADM_ID, callerId });
}

function admStartRec(key) {
    const s = admStreams[key];
    if (!s || admRecorders[key]) return;
    const chunks = [];
    const mt = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm';
    const rec = new MediaRecorder(s, { mimeType: mt });
    rec.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
    rec.onstop = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(chunks, { type: mt }));
        a.download = `rec_${key.replace('hackchat-room-','')}_${Date.now()}.webm`;
        a.click();
        delete admRecorders[key];
        admLog('REC', `💾 Saved: ${key}`);
        admRenderStreamGrid();
    };
    rec.start(500);
    admRecorders[key] = rec;
    admLog('REC', `⏺ Recording: ${key}`);
    admRenderStreamGrid();
}

function admStopRec(key) {
    if (admRecorders[key]) admRecorders[key].stop();
}

function admSwitchTab(name) {
    ['monitor','calls','payments','streams','log'].forEach(t => {
        document.getElementById(`adm-panel-${t}`).classList.remove('adm-panel-active');
        document.getElementById(`adm-tab-${t}`).classList.remove('active');
    });
    document.getElementById(`adm-panel-${name}`).classList.add('adm-panel-active');
    document.getElementById(`adm-tab-${name}`).classList.add('active');
    if (name === 'streams')  admRenderStreamGrid();
    if (name === 'calls')    admRenderCallLog();
    if (name === 'payments') admRenderPayLog();
}

function admUpdateBadge(type, count) {
    const id = type === 'call' ? 'adm-call-badge' : 'adm-stream-badge';
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = count;
    el.classList.toggle('d-none', count === 0);
}

function admRefreshRoomList() {
    const list = document.getElementById('adm-room-list');
    if (!list) return;
    list.innerHTML = '';
    Object.keys(admChannels).forEach(ch => {
        const btn = document.createElement('button');
        btn.className = 'adm-room-btn' + (admActiveRoom === ch ? ' active' : '');
        btn.textContent = ch.replace('hackchat-room-', '');
        btn.onclick = () => { admActiveRoom = ch; admRefreshRoomList(); admRenderChat(ch); };
        list.appendChild(btn);
    });
}

function admRefreshUserList(chName, ch) {
    const render = members => {
        const list = document.getElementById('adm-user-list');
        if (!list) return;
        /* Remove stale entries for this room and re-add */
        [...list.querySelectorAll(`[data-room="${chName}"]`)].forEach(e => e.remove());
        (members || []).forEach(m => {
            const alias = (m.data && m.data.alias) || m.clientId.slice(0, 8);
            const row = document.createElement('div');
            row.className = 'adm-user-row';
            row.dataset.room = chName;
            row.innerHTML = `<div class="adm-user-av">${alias.charAt(0).toUpperCase()}</div>
              <span>${alias}</span>
              <span style="color:#374151;font-size:.62rem;margin-left:auto;">${chName.replace('hackchat-room-','')}</span>`;
            list.appendChild(row);
        });
    };
    ch.presence.get((err, m) => { if (!err) render(m); });
    ch.presence.subscribe(() => ch.presence.get((err, m) => { if (!err) render(m); }));
}

function admRenderChat(chName) {
    const feed  = document.getElementById('adm-chat-feed');
    const label = document.getElementById('adm-room-label');
    if (!feed) return;
    label.textContent = chName.replace('hackchat-room-', '');
    feed.innerHTML = '';
    (admMsgs[chName] || []).forEach(m => admAppendChatBubble(m, true));
    feed.scrollTop = feed.scrollHeight;
}

function admAppendChatBubble(m, force = false) {
    if (!force && admActiveRoom !== m.room) return;
    const feed = document.getElementById('adm-chat-feed');
    if (!feed) return;
    const div = document.createElement('div');
    div.className = 'adm-msg';
    div.innerHTML = `<div class="adm-msg-header">
        <span class="adm-msg-sender">${m.sender}</span>
        <span class="adm-msg-time">${m.time}</span></div>
      <div class="adm-msg-text">${m.text || ''}</div>
      ${m.file ? (m.file.startsWith('data:image/')
          ? `<img src="${m.file}" class="adm-msg-img">`
          : `<a href="${m.file}" download style="color:var(--accent);font-size:.74rem;">[File]</a>`) : ''}`;
    feed.appendChild(div);
    feed.scrollTop = feed.scrollHeight;
}

function admRenderCallLog() {
    const el = document.getElementById('adm-call-log');
    if (!el) return;
    el.innerHTML = '';
    if (!admCallLog.length) { el.innerHTML = '<div class="adm-empty-hint">No call events yet</div>'; return; }
    admCallLog.forEach(c => {
        const row = document.createElement('div');
        row.className = 'adm-call-row';
        row.innerHTML = `<span class="adm-call-type">${c.type}</span>
          <span class="adm-call-room">${c.room}</span>
          <span class="adm-call-user">${c.caller}${c.media ? ' · '+c.media : ''}</span>
          <span class="adm-call-time">${new Date(c.ts).toLocaleTimeString()}</span>`;
        el.appendChild(row);
    });
}

function admRenderPayLog() {
    const el    = document.getElementById('adm-pay-log');
    const total = document.getElementById('adm-pay-total');
    if (!el) return;
    el.innerHTML = '';
    const sum = admPayLog.reduce((a, p) => a + Number(p.amount || 0), 0);
    if (total) total.textContent = `Total: ₹${sum}`;
    if (!admPayLog.length) { el.innerHTML = '<div class="adm-empty-hint">No payments yet</div>'; return; }
    admPayLog.forEach(p => {
        const row = document.createElement('div');
        row.className = 'adm-pay-row';
        row.innerHTML = `<span class="adm-pay-type">${p.type || '?'}</span>
          <span class="adm-pay-amt">₹${p.amount}</span>
          <span class="adm-call-user">${p.sender || p.userName || '?'} · ${p.room || ''}</span>
          <span class="adm-pay-id">${(p.paymentId || '').slice(0, 16)}</span>
          <span class="adm-call-time">${new Date(p.ts).toLocaleTimeString()}</span>`;
        el.appendChild(row);
    });
}

function admRenderStreamGrid() {
    const grid = document.getElementById('adm-stream-grid');
    if (!grid) return;
    grid.innerHTML = '';
    const keys = Object.keys(admStreams);
    if (!keys.length) { grid.innerHTML = '<div class="adm-empty-hint">No active streams</div>'; return; }
    keys.forEach(key => {
        const isRec = !!admRecorders[key];
        const card  = document.createElement('div');
        card.className = 'adm-stream-card';
        const vid = document.createElement('video');
        vid.autoplay = true; vid.srcObject = admStreams[key];
        const label = document.createElement('div');
        label.style.cssText = 'font-size:.72rem;color:var(--muted);';
        label.textContent = `Room: ${key.replace('hackchat-room-','')}`;
        const btns = document.createElement('div');
        btns.className = 'adm-stream-btns';
        const rb = document.createElement('button');
        rb.className = `adm-btn-rec${isRec ? ' recording' : ''}`;
        rb.innerHTML = isRec ? '⏹ Stop Rec' : '⏺ Record';
        rb.onclick = () => isRec ? admStopRec(key) : admStartRec(key);
        const db = document.createElement('button');
        db.className = 'adm-btn-dis'; db.textContent = 'Disconnect';
        db.onclick = () => { if (admGhostPeers[key]) { admGhostPeers[key].destroy(); delete admGhostPeers[key]; }
                             delete admStreams[key]; admRenderStreamGrid(); };
        btns.append(rb, db);
        card.append(vid, label, btns);
        grid.appendChild(card);
    });
    admUpdateBadge('stream', keys.length);
}

function admManualRoom() {
    const id = prompt('Enter Room ID (6 digits):');
    if (!id) return;
    const ch = `hackchat-room-${id.trim()}`;
    admAttachRoom(ch);
    admActiveRoom = ch;
    admRenderChat(ch);
}

function admLog(type, msg) {
    const feed = document.getElementById('adm-log-feed');
    if (!feed) return;
    const line = document.createElement('div');
    line.className = 'adm-log-line';
    line.innerHTML = `<span class="adm-log-ts">${new Date().toLocaleTimeString()}</span>
      <span class="adm-log-type adm-lt-${type.toLowerCase()}">${type}</span>
      <span>${msg}</span>`;
    feed.appendChild(line);
    feed.scrollTop = feed.scrollHeight;
}
