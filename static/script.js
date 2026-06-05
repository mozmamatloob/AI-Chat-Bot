let db = null;

async function initFirebase() {
    try {
        const response = await fetch('/config');
        const config = await response.json();
        if (config.firebaseConfig && config.firebaseConfig.apiKey) {
            firebase.initializeApp(config.firebaseConfig);
            db = firebase.firestore();
            listenForChats();
        } else {
            console.warn("Firebase config is empty. Please set environment variables in your .env file.");
        }
    } catch (err) {
        console.error("Failed to initialize Firebase:", err);
    }
}
initFirebase();


const sidebar           = document.getElementById('sidebar');
const sidebarToggle     = document.getElementById('sidebar-toggle');
const newChatBtn        = document.getElementById('new-chat-btn');
const yourChatsBtn      = document.getElementById('your-chats-btn');
const chatsDropdown     = document.getElementById('chats-dropdown');
const chatMessages      = document.getElementById('chat-messages');
const userInput         = document.getElementById('user-input');
const sendButton        = document.getElementById('send-button');
const stopButton        = document.getElementById('stop-button');
const attachBtn         = document.getElementById('attach-btn');
const attachOptions     = document.getElementById('attach-options');
const photoBtn          = document.getElementById('photo-btn');
const docBtn            = document.getElementById('doc-btn');
const fileInputImage    = document.getElementById('file-input-image');
const fileInputDoc      = document.getElementById('file-input-doc');
const chatTitle         = document.getElementById('chat-title');
const filePreviewBar    = document.getElementById('file-preview-bar');
const filePreviewContent= document.getElementById('file-preview-content');
const filePreviewRemove = document.getElementById('file-preview-remove');

const API_URL    = 'http://127.0.0.1:8000/chat';
const UPLOAD_URL = 'http://127.0.0.1:8000/upload';

let currentChatId  = null;
let allChats       = [];
let recognition;
let pendingFile    = null;   
let typingTimer    = null;   
let isGenerating   = false;  

function listenForChats() {
    if (db) {
        db.collection("chats").orderBy("timestamp", "desc").onSnapshot((snapshot) => {
            allChats = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            updateSidebarUI();
        });
    }
}

function updateSidebarUI() {
    chatsDropdown.innerHTML = '';
    allChats.forEach(chat => {
        const li = document.createElement('li');
        li.textContent = chat.title || "Untitled Chat";
        li.onclick = () => openPastChat(chat.id);
        chatsDropdown.appendChild(li);
    });
}

function typeEffect(element, text, speed = 5) {
    let i = 0;
    element.innerHTML = "";
    if (typingTimer) clearTimeout(typingTimer);

    function type() {
        if (!isGenerating) {
            
            element.innerHTML = marked.parse(text);
            return;
        }
        if (i < text.length) {
            element.innerHTML = marked.parse(text.substring(0, i + 1));
            i++;
            chatMessages.scrollTop = chatMessages.scrollHeight;
            typingTimer = setTimeout(type, speed);
        } else {
            finishGeneration();
        }
    }
    type();
}

function finishGeneration() {
    isGenerating = false;
    stopButton.style.display = 'none';
    sendButton.style.display = '';
}


function showLoadingIndicator() {
    const loader = document.createElement('div');
    loader.className = 'loading-message';
    loader.id = 'loading-indicator';
    loader.innerHTML = `
        <div class="loading-dots"><span></span><span></span><span></span></div>
        <span class="loading-text">Generating...</span>`;
    chatMessages.appendChild(loader);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}
function hideLoadingIndicator() {
    const el = document.getElementById('loading-indicator');
    if (el) el.remove();
}


stopButton.addEventListener('click', () => {
    isGenerating = false;
    if (typingTimer) clearTimeout(typingTimer);
    hideLoadingIndicator();
    finishGeneration();
});


sidebarToggle.addEventListener('click', () => sidebar.classList.toggle('open'));

yourChatsBtn.addEventListener('click', () => {
    chatsDropdown.style.display = chatsDropdown.style.display === 'none' ? 'block' : 'none';
});

newChatBtn.addEventListener('click', () => {
    currentChatId = null;
    chatMessages.innerHTML = `
        <div class="message bot-message">
            <div class="content"><p>Hello! How can I help you today?</p></div>
            <div class="message-actions">
                <span class="action-icon" title="Read aloud" onclick="readAloud(this.parentElement.previousElementSibling.innerText)">🔊</span>
                <span class="action-icon" title="Copy" onclick="copyText(this.parentElement.previousElementSibling.innerText)">📋</span>
            </div>
        </div>`;
    chatTitle.textContent = 'New Chat';
    userInput.value = '';
    clearFilePreview();
});

function openPastChat(id) {
    const chat = allChats.find(c => c.id === id);
    if (!chat) return;
    currentChatId = id;
    chatTitle.textContent = chat.title || 'Chat';
    chatMessages.innerHTML = '';
    (chat.messages || []).forEach(msg => {
        appendMessageUI(msg.sender, msg.text, false, msg.imageDataUrl || null, msg.fileInfo || null);
    });
}


function fileIcon(name = '') {
    const ext = name.split('.').pop().toLowerCase();
    const map = { pdf:'📄', doc:'📝', docx:'📝', txt:'🗒️', csv:'📊', xls:'📊', xlsx:'📊', ppt:'📑', pptx:'📑' };
    return map[ext] || '📁';
}


/**
 * @param {string}      sender       'user' | 'bot'
 * @param {string}      text         message text / reply
 * @param {boolean}     animate      typing effect for bot text
 * @param {string|null} imageDataUrl base64 image (user uploaded image)
 * @param {object|null} fileInfo     { name, type } for doc files
 */
function appendMessageUI(sender, text, animate = false, imageDataUrl = null, fileInfo = null) {
    const msgDiv = document.createElement('div');
    msgDiv.className = `message ${sender}-message`;

    const contentDiv = document.createElement('div');
    contentDiv.className = 'content';

    if (imageDataUrl) {
        const img = document.createElement('img');
        img.src = imageDataUrl;
        img.className = 'chat-image';
        img.title = 'Click to view full size';
        img.onclick = () => window.open(imageDataUrl, '_blank');
        contentDiv.appendChild(img);
    }

    if (fileInfo && !imageDataUrl) {
        const chip = document.createElement('div');
        chip.className = 'chat-file-chip';
        chip.innerHTML = `<span class="chip-icon">${fileIcon(fileInfo.name)}</span>
                          <span class="chip-name">${escapeHtml(fileInfo.name)}</span>`;
        contentDiv.appendChild(chip);
    }

    if (sender === 'bot') {
        if (text && text.startsWith('__IMAGE_GENERATED__:')) {
            const parts    = text.split(':__CAPTION__:');
            const imageUrl = parts[0].replace('__IMAGE_GENERATED__:', '');
            const caption  = parts[1] || 'Generated image';

            const wrapper = document.createElement('div');
            wrapper.className = 'generated-image-wrapper';

            const loadingNote = document.createElement('p');
            loadingNote.className = 'gen-img-loading';
            loadingNote.textContent = '🎨 Loading generated image...';
            wrapper.appendChild(loadingNote);

            const genImg = document.createElement('img');
            genImg.className = 'gen-img';
            genImg.alt = caption;
            genImg.onload  = () => loadingNote.remove();
            genImg.onerror = () => { loadingNote.textContent = '⚠️ Image failed to load. Try again.'; };
            genImg.src = imageUrl;

            const capEl = document.createElement('p');
            capEl.className = 'gen-img-caption';
            capEl.innerHTML = marked.parse(caption);

            const dlBtn = document.createElement('a');
            dlBtn.className = 'gen-img-download';
            dlBtn.href = imageUrl;
            dlBtn.download = 'generated-image.jpg';
            dlBtn.target = '_blank';
            dlBtn.rel = 'noopener noreferrer';
            dlBtn.innerHTML = '⬇️ Download image';

            wrapper.appendChild(genImg);
            wrapper.appendChild(capEl);
            wrapper.appendChild(dlBtn);
            contentDiv.appendChild(wrapper);

        } else if (text) {
            if (!animate) contentDiv.innerHTML = marked.parse(text);
        }

        msgDiv.appendChild(contentDiv);

        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'message-actions';
        actionsDiv.innerHTML = `
            <span class="action-icon" title="Read aloud" onclick="readAloud(this.parentElement.previousElementSibling.innerText)">🔊</span>
            <span class="action-icon" title="Copy" onclick="copyText(this.parentElement.previousElementSibling.innerText)">📋</span>`;
        msgDiv.appendChild(actionsDiv);
        chatMessages.appendChild(msgDiv);

        if (animate && text && !text.startsWith('__IMAGE_GENERATED__:')) {
            isGenerating = true;
            stopButton.style.display = 'flex';
            sendButton.style.display = 'none';
            typeEffect(contentDiv, text);
        } else {
            finishGeneration();
        }

    } else {
    
        if (text) {
            const p = document.createElement('p');
            p.textContent = text;
            contentDiv.appendChild(p);
        }

        msgDiv.appendChild(contentDiv);

        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'message-actions';
        if (text) {
            actionsDiv.innerHTML = `
                <span class="action-icon" title="Copy" onclick="copyText(this.parentElement.previousElementSibling.querySelector('p')?.innerText || '')">📋</span>`;
        }
        msgDiv.appendChild(actionsDiv);
        chatMessages.appendChild(msgDiv);
    }

    chatMessages.scrollTop = chatMessages.scrollHeight;
}

function showFilePreview(file) {
    filePreviewContent.innerHTML = '';

    if (file.type.startsWith('image/')) {
        fileToDataUrl(file).then(dataUrl => {
            const img = document.createElement('img');
            img.src = dataUrl;
            img.className = 'preview-thumb';
            const name = document.createElement('span');
            name.style.cssText = 'font-size:13px;color:#ccc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px;';
            name.textContent = file.name;
            filePreviewContent.appendChild(img);
            filePreviewContent.appendChild(name);
        });
    } else {
        const chip = document.createElement('div');
        chip.className = 'preview-doc-chip';
        chip.innerHTML = `<span class="chip-icon">${fileIcon(file.name)}</span>
                          <span class="chip-name">${escapeHtml(file.name)}</span>`;
        filePreviewContent.appendChild(chip);
    }

    filePreviewBar.style.display = 'flex';
}

function clearFilePreview() {
    pendingFile = null;
    filePreviewBar.style.display = 'none';
    filePreviewContent.innerHTML = '';
    fileInputImage.value = '';
    fileInputDoc.value = '';
}

filePreviewRemove.addEventListener('click', clearFilePreview);

async function sendMessage(message, file = null) {
    const actualFile = file || pendingFile;
    if (!message && !actualFile) return;
    if (isGenerating) return; 

    if (!currentChatId) currentChatId = Date.now().toString();

    if (message) appendMessageUI('user', message);
    userInput.value = '';

    let imageDataUrl = null;
    let fileInfo     = null;

    if (actualFile) {
        if (actualFile.type.startsWith('image/')) {
            imageDataUrl = await fileToDataUrl(actualFile);
            appendMessageUI('user', '', false, imageDataUrl, null);
        } else {
            fileInfo = { name: actualFile.name, type: actualFile.type };
            appendMessageUI('user', '', false, null, fileInfo);
        }
    }

    clearFilePreview();
    showLoadingIndicator();

    try {
        let response;
        if (actualFile) {
            const formData = new FormData();
            formData.append('file', actualFile);
            formData.append('message', message || '');
            response = await fetch(UPLOAD_URL, { method: 'POST', body: formData });
        } else {
            response = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message })
            });
        }

        const data = await response.json();
        hideLoadingIndicator();

        if (data.status === 'success') {
            const isImageGen = data.type === 'image';
            appendMessageUI('bot', data.reply, !isImageGen);

            if (db) {
                const chatRef  = db.collection("chats").doc(currentChatId);
                const chatData = allChats.find(c => c.id === currentChatId) || { messages: [] };
                const newMsgs  = [];
                if (message)      newMsgs.push({ sender: 'user', text: message });
                if (imageDataUrl) newMsgs.push({ sender: 'user', text: '', imageDataUrl });
                if (fileInfo)     newMsgs.push({ sender: 'user', text: '', fileInfo });
                newMsgs.push({ sender: 'bot', text: data.reply });

                await chatRef.set({
                    title: (message || actualFile?.name || "Chat").substring(0, 30),
                    messages: [...(chatData.messages || []), ...newMsgs],
                    timestamp: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
            } else {
                console.warn("Firestore db is not initialized. Message not saved to database.");
            }
        } else {
            hideLoadingIndicator();
            appendMessageUI('bot', '⚠️ Server returned an error. Please try again.');
        }
    } catch (err) {
        hideLoadingIndicator();
        appendMessageUI('bot', '⚠️ Cannot connect to server. Make sure your backend is running on port 8000.');
        console.error(err);
    }
}


function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = e => resolve(e.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

function escapeHtml(str) {
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function readAloud(text) {
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

function copyText(text) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
        const el = event?.target;
        if (el) { const orig = el.textContent; el.textContent = '✅'; setTimeout(() => el.textContent = orig, 1000); }
    });
}

if ('webkitSpeechRecognition' in window) {
    recognition = new webkitSpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = true;

    const micBtn = document.getElementById('mic-btn');

    recognition.onstart = () => {
        userInput.classList.add('recording-active');
        userInput.placeholder = "Listening...";
        micBtn.style.color = "#ff4b4b";
    };
    recognition.onresult = (e) => { userInput.value = e.results[0][0].transcript; };
    recognition.onend    = () => {
        userInput.classList.remove('recording-active');
        userInput.placeholder = "Type your message...";
        micBtn.style.color = "";
    };
    micBtn.addEventListener('click', () => {
        if (userInput.classList.contains('recording-active')) recognition.stop();
        else recognition.start();
    });
}

sendButton.addEventListener('click', () => sendMessage(userInput.value.trim()));
userInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isGenerating) sendMessage(userInput.value.trim()); });

attachBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    attachOptions.style.display = attachOptions.style.display === 'none' ? 'block' : 'none';
});

photoBtn.addEventListener('click', () => {
    fileInputImage.click();
    attachOptions.style.display = 'none';
});
docBtn.addEventListener('click', () => {
    fileInputDoc.click();
    attachOptions.style.display = 'none';
});


fileInputImage.addEventListener('change', () => {
    if (fileInputImage.files.length > 0) {
        pendingFile = fileInputImage.files[0];
        showFilePreview(pendingFile);
    }
});


fileInputDoc.addEventListener('change', () => {
    if (fileInputDoc.files.length > 0) {
        pendingFile = fileInputDoc.files[0];
        showFilePreview(pendingFile);
    }
});

document.addEventListener('click', (e) => {
    if (!attachBtn.contains(e.target) && !attachOptions.contains(e.target)) {
        attachOptions.style.display = 'none';
    }
});
