document.addEventListener('DOMContentLoaded', async () => {
    // 確保在所有元素被參照之前先載入主題，使初始顯示正確
    loadThemePreference();

    const calendarEl = document.getElementById('calendar');
    const currentMonthYearEl = document.getElementById('current-month-year');
    const selectedDateDisplayEl = document.getElementById('selected-date-display');
    const diaryEntryEl = document.getElementById('diary-entry');
    const saveBtn = document.getElementById('save-btn');
    const deleteBtn = document.getElementById('delete-btn');
    const showAllBtn = document.getElementById('show-all-btn');
    const copyBtn = document.getElementById('copy-btn');
    const searchBtn = document.getElementById('search-btn');
    const searchInput = document.getElementById('search-input');
    const clearAllBtn = document.getElementById('clear-all-btn');
    const editTodayBtn = document.getElementById('edit-today-btn');
    const resultsArea = document.getElementById('results-area');
    const themeToggleBtn = document.getElementById('theme-toggle');

    // 匯出與匯入按鈕與元素
    const exportBtn = document.getElementById('export-btn');
    const importBtn = document.getElementById('import-btn');
    const importFile = document.getElementById('import-file');

    let currentMonth = new Date().getMonth();
    let currentYear = new Date().getFullYear();
    let selectedDate = new Date();

    // 用於防止非同步競態條件（Race Condition）的序號計數器
    let displayRequestToken = 0;

    // --- 工具函式 ---
    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    async function copyTextToClipboard(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (!ok) {
            throw new Error('execCommand copy failed');
        }
    }

    // --- IndexedDB 設定（含連線快取與阻塞提示） ---
    const DB_NAME = 'MyDiaryDatabase';
    const STORE_NAME = 'entries';
    const DB_VERSION = 1;
    let dbInstance = null;

    function openDB() {
        if (dbInstance) {
            return Promise.resolve(dbInstance);
        }
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onerror = () => reject(request.error);
            request.onblocked = () => {
                console.warn('IndexedDB 升級被其他分頁阻塞，請關閉其他分頁後再試。');
            };
            request.onsuccess = () => {
                dbInstance = request.result;
                dbInstance.onversionchange = () => {
                    dbInstance.close();
                    dbInstance = null;
                };
                resolve(dbInstance);
            };
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);// 以日期字串作為 Key
                }
            };
        });
    }

    async function getDiary(date) {
        try {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction(STORE_NAME, 'readonly');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.get(date);
                request.onsuccess = () => resolve(request.result || '');
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('讀取日記失敗:', error);
            return '';
        }
    }

    // [優化 1] 改用 Cursor（游標）逐筆讀取，避免一次載入過大記憶體
    async function getAllDiaries() {
        try {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction(STORE_NAME, 'readonly');
                const store = transaction.objectStore(STORE_NAME);
                const diaries = {};

                const request = store.openCursor();
                request.onsuccess = (event) => {
                    const cursor = event.target.result;
                    if (cursor) {
                        diaries[cursor.key] = cursor.value;
                        cursor.continue();
                    } else {
                        resolve(diaries);
                    }
                };
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('取得所有日記失敗:', error);
            return {};
        }
    }

    async function saveDiaryEntryToDB(date, content) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const trimmed = content.trim();

            if (trimmed === '') {
                store.delete(date);
            } else {
                store.put(trimmed, date);
            }

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('提交中止'));
        });
    }

    // 單一提交批次寫入（用於匯入）
    async function batchSaveDiariesToDB(entriesMap) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);

            for (const [date, content] of entriesMap.entries()) {
                const trimmed = String(content).trim();
                if (trimmed === '') {
                    store.delete(date);
                } else {
                    store.put(trimmed, date);
                }
            }

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('批次提交中止'));
        });
    }

    async function deleteDiaryEntryFromDB(date) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            store.delete(date);

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('刪除提交中止'));
        });
    }

    async function clearAllDiariesFromDB() {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            store.clear();

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('清除提交中止'));
        });
    }

    // --- 主題切換功能 ---
    themeToggleBtn.addEventListener('click', () => {
        document.body.classList.toggle('dark-mode');
        const isDarkMode = document.body.classList.contains('dark-mode');
        localStorage.setItem('themePreference', isDarkMode ? 'dark' : 'light');
    });

    function loadThemePreference() {
        const savedTheme = localStorage.getItem('themePreference');
        if (savedTheme === 'dark') {
            document.body.classList.add('dark-mode');
        } else if (savedTheme === 'light') {
            document.body.classList.remove('dark-mode');
        }
    }

    function formatDate(dateObj) {
        const year = dateObj.getFullYear();
        const month = (dateObj.getMonth() + 1).toString().padStart(2, '0');
        const day = dateObj.getDate().toString().padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    async function displayDiaryEntry(date) {
        const currentToken = ++displayRequestToken;

        selectedDateDisplayEl.textContent = `編輯日記：${date}`;
        const content = await getDiary(date);

        if (currentToken !== displayRequestToken) return;

        diaryEntryEl.value = content;
        resultsArea.innerHTML = '';
        copyBtn.style.display = 'none';

        document.querySelectorAll('.day.selected').forEach(d => d.classList.remove('selected'));
        const dayCell = document.querySelector(`.day[data-date="${date}"]`);
        if (dayCell) {
            dayCell.classList.add('selected');
        }
    }

    async function renderCalendar() {
        calendarEl.innerHTML = '';
        const daysOfWeek = ['日', '一', '二', '三', '四', '五', '六'];
        daysOfWeek.forEach(day => {
            const dayHeader = document.createElement('div');
            dayHeader.classList.add('day-header');
            dayHeader.textContent = day;
            calendarEl.appendChild(dayHeader);
        });

        const firstDay = new Date(currentYear, currentMonth, 1);
        const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
        const startDayIndex = firstDay.getDay();
        const todayStr = formatDate(new Date());

        const diaries = await getAllDiaries();

        currentMonthYearEl.textContent = `${currentYear} 年 ${currentMonth + 1} 月`;

        for (let i = 0; i < startDayIndex; i++) {
            const emptyDay = document.createElement('div');
            emptyDay.classList.add('day');
            calendarEl.appendChild(emptyDay);
        }

        for (let i = 1; i <= daysInMonth; i++) {
            const day = document.createElement('div');
            day.classList.add('day');
            day.textContent = i;
            const dateStr = formatDate(new Date(currentYear, currentMonth, i));
            day.dataset.date = dateStr;

            if (dateStr === todayStr) {
                day.classList.add('today');
            }

            if (diaries[dateStr]) {
                day.classList.add('has-entry');
            }

            day.addEventListener('click', async () => {
                selectedDate = new Date(currentYear, currentMonth, i);
                await displayDiaryEntry(dateStr);
            });
            calendarEl.appendChild(day);
        }

        await displayDiaryEntry(formatDate(selectedDate));
    }

    document.getElementById('prev-month').addEventListener('click', async () => {
        currentMonth--;
        if (currentMonth < 0) {
            currentMonth = 11;
            currentYear--;
        }
        await renderCalendar();
    });

    document.getElementById('next-month').addEventListener('click', async () => {
        currentMonth++;
        if (currentMonth > 11) {
            currentMonth = 0;
            currentYear++;
        }
        await renderCalendar();
    });

    saveBtn.addEventListener('click', async () => {
        try {
            const content = diaryEntryEl.value.trim();
            const dateStr = formatDate(selectedDate);

            await saveDiaryEntryToDB(dateStr, content);
            await renderCalendar();
            alert(content === '' ? `內容為空，已刪除 ${dateStr} 的日記。` : '日記已儲存/更新！');
        } catch (error) {
            console.error('儲存失敗:', error);
            alert('儲存失敗，請檢查瀏覽器儲存空間或權限。');
        }
    });

    deleteBtn.addEventListener('click', async () => {
        try {
            const dateStr = formatDate(selectedDate);
            const currentContent = await getDiary(dateStr);

            if (!currentContent) {
                alert('這天沒有記錄日記，無需刪除！');
                return;
            }

            if (confirm(`確定要刪除 ${dateStr} 的日記嗎？`)) {
                if (confirm('真的決定刪除？此操作不可逆！')) {
                    await deleteDiaryEntryFromDB(dateStr);
                    await renderCalendar();
                    await displayDiaryEntry(dateStr);
                    alert('日記已刪除！');
                }
            }
        } catch (error) {
            console.error('刪除失敗:', error);
            alert('刪除過程發生錯誤！');
        }
    });

    editTodayBtn.addEventListener('click', async () => {
        selectedDate = new Date();
        currentMonth = selectedDate.getMonth();
        currentYear = selectedDate.getFullYear();
        await renderCalendar();
    });

    // DocumentFragment 批次渲染 + XSS 防護 + 正則跳脫
    function displayDiariesList(diaries, searchTerm = '') {
        resultsArea.innerHTML = '';
        copyBtn.style.display = 'inline-block';
        let allContentString = '';
        let matchCount = 0;

        const fragment = document.createDocumentFragment();
        const statsEl = document.createElement('div');
        const keys = Object.keys(diaries).sort().reverse();

        fragment.appendChild(statsEl);

        const safeSearchRegex = searchTerm
            ? new RegExp(`(${escapeRegExp(escapeHtml(searchTerm))})`, 'gi')
            : null;
        const matchCountRegex = searchTerm
            ? new RegExp(escapeRegExp(searchTerm), 'gi')
            : null;

        keys.forEach(date => {
            const rawContent = diaries[date];
            let safeHtmlContent = escapeHtml(rawContent).replace(/\r?\n/g, '<br>');

            if (searchTerm && matchCountRegex && safeSearchRegex) {
                const matches = rawContent.match(matchCountRegex);
                if (matches) {
                    matchCount += matches.length;
                    safeHtmlContent = safeHtmlContent.replace(
                        safeSearchRegex,
                        '<span class="highlight">$1</span>'
                    );
                }
            }

            const entryDiv = document.createElement('div');
            entryDiv.className = 'diary-card';

            const dateStrong = document.createElement('strong');
            dateStrong.textContent = date;
            entryDiv.appendChild(dateStrong);
            entryDiv.appendChild(document.createElement('br'));

            const contentSpan = document.createElement('span');
            contentSpan.innerHTML = safeHtmlContent;
            entryDiv.appendChild(contentSpan);

            fragment.appendChild(entryDiv);

            allContentString += `${date}, ${rawContent}\n`;
        });

        const statsP = document.createElement('p');
        const statsStrong = document.createElement('strong');
        if (searchTerm) {
            statsStrong.textContent = `搜尋統計：找到 ${keys.length} 篇日記，關鍵字「${searchTerm}」共出現 ${matchCount} 次。`;
        } else {
            statsStrong.textContent = `總計：共 ${keys.length} 篇日記。`;
        }
        statsP.appendChild(statsStrong);
        statsEl.appendChild(statsP);

        resultsArea.appendChild(fragment);

        copyBtn.onclick = async () => {
            try {
                await copyTextToClipboard(allContentString);
                alert('所有日記內容已複製到剪貼簿！');
            } catch (err) {
                console.error('複製失敗: ', err);
                alert('複製失敗，請手動選取複製。');
            }
        };
    }

    showAllBtn.addEventListener('click', async () => {
        try {
            const diaries = await getAllDiaries();
            displayDiariesList(diaries);
        } catch (error) {
            console.error('顯示全部失敗:', error);
            alert('無法載入日記清單！');
        }
    });

    searchBtn.addEventListener('click', async () => {
        const searchTerm = searchInput.value.trim();
        if (searchTerm === '') {
            alert('請輸入搜尋關鍵字。');
            return;
        }
        try {
            const diaries = await getAllDiaries();
            // 將搜尋關鍵字轉成小寫
            const lowerSearchTerm = searchTerm.toLowerCase();
            const filteredDiaries = Object.keys(diaries)
                // 檢查時把日記內容轉成小寫來比對，實現不分大小寫
                .filter(date => diaries[date].toLowerCase().includes(lowerSearchTerm))
                .reduce((obj, key) => {
                    obj[key] = diaries[key];
                    return obj;
                }, {});

            // 注意：這裡傳入原本的 searchTerm 給 displayDiariesList，
            // 這樣畫面上高亮顯示（Highlight）時才能保留原本的大小寫樣貌
            displayDiariesList(filteredDiaries, searchTerm);
        } catch (error) {
            console.error('搜尋失敗:', error);
            alert('搜尋過程發生錯誤！');
        }
    });

    clearAllBtn.addEventListener('click', async () => {
        if (confirm('確定要清除所有日記嗎？此操作不可逆！')) {
            if (confirm('不後悔嗎？真的決定刪除？')) {
                if (confirm('最後一次問你：確定要刪除所有日記？')) {
                    try {
                        await clearAllDiariesFromDB();
                        alert('所有日記已清除。');
                        await renderCalendar();
                        diaryEntryEl.value = '';
                        resultsArea.innerHTML = '';
                    } catch (error) {
                        console.error('清除全部失敗:', error);
                        alert('清除操作失敗。');
                    }
                }
            }
        }
    });

    // 匯出日記成 日記.txt（倒序：最新日期在第一行，保留多行內容）
    async function exportDiariesToFile() {
        const diaries = await getAllDiaries();
        const keys = Object.keys(diaries).sort().reverse();

        if (keys.length === 0) {
            return false;
        }

        const fileContent = keys
            .map(date => `${date}, ${diaries[date]}`)
            .join('\n') + '\n';

        const blob = new Blob([fileContent], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = '日記.txt';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return true;
    }

    if (exportBtn) {
        exportBtn.addEventListener('click', async () => {
            try {
                const success = await exportDiariesToFile();
                if (!success) {
                    alert('目前沒有任何日記可以匯出。');
                    return;
                }
                alert('「日記.txt」匯出成功！');
            } catch (error) {
                console.error('匯出失敗:', error);
                alert('匯出日記時發生錯誤！');
            }
        });
    }

    // 解析支援多行斷行的純文字檔（方案 A）
    function parseDiaryTextMultiLine(text) {
        const lines = text.split(/\r?\n/);
        const parsedMap = new Map();
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        let currentDate = null;
        let skippedOrphanLines = 0;

        for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (!line.trim()) continue;

            const firstCommaIndex = line.indexOf(',');
            const candidateDate = firstCommaIndex !== -1
                ? line.slice(0, firstCommaIndex).trim()
                : '';

            if (dateRegex.test(candidateDate)) {
                currentDate = candidateDate;
                const content = line.slice(firstCommaIndex + 1).trim();

                if (parsedMap.has(currentDate)) {
                    const prev = parsedMap.get(currentDate);
                    parsedMap.set(currentDate, content ? `${prev}【${content}】` : prev);
                } else {
                    parsedMap.set(currentDate, content);
                }
            } else if (currentDate) {
                const prev = parsedMap.get(currentDate);
                const trimmedLine = line.trim();
                parsedMap.set(currentDate, prev ? `${prev}\n${trimmedLine}` : trimmedLine);
            } else {
                skippedOrphanLines++;
            }
        }

        return { parsedMap, skippedOrphanLines };
    }

    // 全部匯入（含安全備份詢問、方案 A 多行解析、同檔/跨檔【】合併、單一提交批次寫入）
    if (importBtn && importFile) {
        importBtn.addEventListener('click', () => {
            importFile.click();
        });

        importFile.addEventListener('change', async (event) => {
            const file = event.target.files[0];
            if (!file) return;

            const confirmImport = confirm('匯入會合併/覆蓋現有資料。是否先匯出舊資料為「日記.txt」再進行匯入？');

            try {
                if (confirmImport) {
                    await exportDiariesToFile();
                } else {
                    const forceOverwrite = confirm('確定不備份就直接匯入嗎？');
                    if (!forceOverwrite) {
                        importFile.value = '';
                        return;
                    }
                }

                const text = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = e => resolve(e.target.result);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsText(file, 'UTF-8');
                });

                const { parsedMap, skippedOrphanLines } = parseDiaryTextMultiLine(text);

                if (parsedMap.size === 0) {
                    alert('檔案中找不到任何符合 YYYY-MM-DD 格式的日記。');
                    return;
                }

                const existingDiaries = await getAllDiaries();
                const finalMap = new Map();

                for (const [dateStr, importedContent] of parsedMap.entries()) {
                    const existingContent = existingDiaries[dateStr];
                    if (existingContent) {
                        const merged = importedContent
                            ? `${existingContent}【${importedContent}】`
                            : existingContent;
                        finalMap.set(dateStr, merged);
                    } else {
                        finalMap.set(dateStr, importedContent);
                    }
                }

                await batchSaveDiariesToDB(finalMap);
                await renderCalendar();

                const skipMsg = skippedOrphanLines > 0
                    ? `（另有 ${skippedOrphanLines} 行在首筆日期前被略過）`
                    : '';
                alert(`匯入完成！共處理了 ${finalMap.size} 個日期的日記${skipMsg}。`);
            } catch (error) {
                console.error('匯入解析或寫入失敗:', error);
                alert('檔案格式錯誤或匯入失敗，資料庫未做部分寫入。');
            } finally {
                importFile.value = '';
            }
        });
    }

    // 初始化月曆和顯示當前日記
    try {
        await renderCalendar();
    } catch (error) {
        console.error('初始化月曆失敗:', error);
    }
});