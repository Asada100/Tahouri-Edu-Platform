// Activity Session Manager v1.8
// Stable session lifecycle and engine-level restore.
// Completion cleanup is performed by ActivityLifecycle after completion data is processed.
const ActivitySessionManager = {
    BASE_KEY: "Tahouri_ActivitySession",
    VERSION: "1.9",
    SCHEMA_VERSION: 1,
    currentSession: null,
    exitControlId: "activitySessionControl",
    overlayId: "activitySessionOverlay",
    gameplayActive: false,
    initialized: false,
    restoringSession: false,

    storageKey() {
        return typeof ProfileContext !== "undefined" && typeof ProfileContext.key === "function"
            ? ProfileContext.key(this.BASE_KEY)
            : null;
    },

    validateSession(session) {
        if (!session || typeof session !== "object" || Array.isArray(session)) return false;
        if (session.version !== this.VERSION) return false;
        // Sessions written before schemaVersion was introduced are treated as
        // schema v1 only when they carry the exact known manager version.
        if (session.schemaVersion !== undefined && session.schemaVersion !== this.SCHEMA_VERSION) return false;
        if (typeof session.profileId !== "string" || !session.profileId) return false;
        if (
            typeof ProfileContext === "undefined" ||
            typeof ProfileContext.getStudentId !== "function" ||
            session.profileId !== ProfileContext.getStudentId()
        ) return false;
        if (typeof session.activityId !== "string" || !session.activityId) return false;
        if (!["active", "resumable"].includes(session.status)) return false;
        // A newly started activity is persisted before its first gameplay snapshot.
        // The active/null state is valid for that short initial window only.
        if (typeof session.activityType !== "string" || !session.activityType) return false;
        if (session.engineState === null && session.status === "active") return true;
        if (!session.engineState || typeof session.engineState !== "object" || Array.isArray(session.engineState)) return false;

        const type = session.activityType;
        const data = session.engineState;
        if (type === "DictationEngine" || type === "dictation") {
            return data.kind === "dictation" && !!data.state && typeof data.state === "object" &&
                !!data.content && Array.isArray(data.content.questions) && data.content.questions.length > 0;
        }
        if (type === "WordPuzzleEngine" || type === "wordPuzzle") {
            return data.kind === "wordPuzzle" &&
                !!data.state && typeof data.state === "object" && !Array.isArray(data.state) &&
                !!data.round && typeof data.round === "object" && !Array.isArray(data.round);
        }
        if (type === "QuizEngine" || type === "quiz") {
            return data.kind === "quiz" && !!data.state && typeof data.state === "object" &&
                Array.isArray(data.questions) && data.questions.length > 0 &&
                Number.isInteger(data.currentQuestion) && data.currentQuestion >= 0 &&
                data.currentQuestion < data.questions.length;
        }
        if (type === "MemoryEngine" || type === "memory") {
            return data.kind === "memory" && Array.isArray(data.cards) && data.cards.length > 0 &&
                Number.isInteger(data.totalPairs) && data.totalPairs > 0 &&
                Number.isInteger(data.matchedPairs) && data.matchedPairs >= 0 &&
                data.matchedPairs <= data.totalPairs;
        }
        if (type === "PuzzleEngine" || type === "puzzle") {
            return data.kind === "puzzle" && !!data.state && typeof data.state === "object" &&
                Array.isArray(data.items) && !!data.puzzle && typeof data.puzzle === "object";
        }
        if (type === "ClassificationEngine" || type === "classification") {
            return Array.isArray(data.items) && data.items.length > 0 &&
                Array.isArray(data.categories) && data.categories.length > 0;
        }
        if (type === "MatchingEngine" || type === "matching") {
            const state = data.state;
            return data.kind === "matching" && !!state && state.type === "matching" &&
                !!state.activity && state.activity.id === session.activityId &&
                !!state.matching && Array.isArray(state.matching.pairs) && state.matching.pairs.length > 0 &&
                Array.isArray(state.leftItems) && state.leftItems.length > 0 &&
                Array.isArray(state.rightItems) && state.rightItems.length > 0 &&
                Array.isArray(state.matchedPairs) && Array.isArray(state.matchedLeftIds) &&
                Number.isInteger(state.moves) && state.moves >= 0 &&
                !!state.state && state.state.started === true;
        }
        if (type === "composite") {
            const state = data.state, composite = state && state.state, content = state && state.content;
            if (data.kind !== "composite" || !state || state.type !== "composite" ||
                !state.activity || state.activity.id !== session.activityId ||
                !content || content.mode !== "composite" || !Array.isArray(content.stages) || !content.stages.length ||
                !composite || composite.started !== true || composite.finished === true ||
                !Number.isInteger(composite.currentStage) || composite.currentStage < 0 ||
                composite.currentStage >= content.stages.length || !Array.isArray(composite.answers) ||
                composite.answers.length > content.stages.length || !data.screen ||
                (data.screen.activeMatchingStageId !== null && typeof data.screen.activeMatchingStageId !== "string")) return false;
            const stage = content.stages[composite.currentStage];
            if (stage.interaction === "matching") {
                const child = data.matching;
                return !!child && child.kind === "matching" && !!child.state &&
                    child.state.type === "matching" && !!child.state.activity &&
                    child.state.activity.id === session.activityId + "::" + stage.id &&
                    child.state.state && child.state.state.started === true &&
                    data.screen.activeMatchingStageId === stage.id;
            }
            return data.matching === null && data.screen.activeMatchingStageId === null;
        }
        return false;
    },

    load(activityId) {
        const key = this.storageKey();
        if (!key || typeof SaveManager === "undefined") return null;

        const session = SaveManager.load(key);
        if (!this.validateSession(session)) {
            // Reject unsupported or malformed snapshots without deleting them.
            // This preserves evidence and allows a future compatible migrator.
            this.currentSession = null;
            return null;
        }

        if (activityId && session.activityId !== activityId) return null;

        this.currentSession = session;
        return session;
    },

    save(session) {
        const key = this.storageKey();
        if (!key || typeof SaveManager === "undefined" || !session ||
            typeof SaveManager.readRaw !== "function" ||
            typeof SaveManager.writeRaw !== "function" ||
            typeof SaveManager.restoreRaw !== "function") return false;

        const rawSnapshot = SaveManager.readRaw(key);
        if (!rawSnapshot || rawSnapshot.ok !== true) return false;
        session.version = this.VERSION;
        session.schemaVersion = this.SCHEMA_VERSION;
        session.updatedAt = Date.now();
        const serialized = JSON.stringify(session);
        let writeAttempted = false;

        const rollback = () => {
            if (!writeAttempted) return true;
            try {
                if (!SaveManager.restoreRaw(key, rawSnapshot)) return false;
                const verified = SaveManager.readRaw(key);
                return !!verified && verified.ok === true &&
                    verified.exists === rawSnapshot.exists &&
                    verified.value === rawSnapshot.value;
            } catch (error) {
                console.error("ActivitySessionManager: Session save rollback failed.", error);
                return false;
            }
        };

        try {
            writeAttempted = true;
            if (SaveManager.writeRaw(key, serialized) !== true) {
                if (!rollback()) console.error("ActivitySessionManager: Session save rollback incomplete.");
                return false;
            }
            const readBack = SaveManager.readRaw(key);
            if (!readBack || readBack.ok !== true || !readBack.exists || readBack.value !== serialized) {
                if (!rollback()) console.error("ActivitySessionManager: Session save rollback incomplete.");
                return false;
            }
            const verified = JSON.parse(readBack.value);
            if (!this.validateSession(verified) || verified.id !== session.id ||
                verified.profileId !== session.profileId || verified.activityId !== session.activityId ||
                verified.activityType !== session.activityType || verified.status !== session.status) {
                if (!rollback()) console.error("ActivitySessionManager: Session save rollback incomplete.");
                return false;
            }
            this.currentSession = session;
            return true;
        } catch (error) {
            if (!rollback()) console.error("ActivitySessionManager: Session save rollback incomplete.");
            console.error("ActivitySessionManager: Session save failed.", error);
            return false;
        }
    },

    clear() {
        const key = this.storageKey();
        if (key && typeof SaveManager !== "undefined") SaveManager.remove(key);
        this.currentSession = null;
        this.restoringSession = false;
    },

    getEngine(name) {
        if (typeof EngineManager === "undefined") return null;
        try {
            return EngineManager.getEngine(name);
        } catch (error) {
            console.error("ActivitySessionManager engine error", error);
            return null;
        }
    },

    type(activity) {
        return activity ? (activity.engine || activity.type || null) : null;
    },

    generateSessionId() {
        const provider = typeof globalThis !== "undefined" ? globalThis.crypto : null;
        if (!provider) throw new Error("Secure cryptographic randomness is unavailable.");
        if (typeof provider.randomUUID === "function") {
            const uuid = provider.randomUUID();
            if (typeof uuid !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) {
                throw new Error("crypto.randomUUID() returned an invalid UUID v4.");
            }
            return "activity-session-" + uuid.toLowerCase();
        }
        if (typeof provider.getRandomValues !== "function") {
            throw new Error("Secure crypto.getRandomValues() is unavailable.");
        }
        const bytes = new Uint8Array(16);
        provider.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
        const uuid = hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
        return "activity-session-" + uuid;
    },

    snapshot(activity) {
        const engineName = this.type(activity);
        const engine = this.getEngine(engineName);
        if (!engine) return null;

        if (engineName === "composite") {
            if (typeof engine.getSessionState !== "function") return null;
            const state = engine.getSessionState();
            if (!state || state.type !== "composite" ||
                typeof CompositeActivityScreen === "undefined") return null;
            const currentStage = state.content.stages[state.state.currentStage];
            const matching = currentStage && currentStage.interaction === "matching" &&
                typeof MatchingEngine !== "undefined" && typeof MatchingEngine.getSessionState === "function"
                ? MatchingEngine.getSessionState() : null;
            return {
                kind: "composite",
                state: JSON.parse(JSON.stringify(state)),
                screen: {
                    activeMatchingStageId: CompositeActivityScreen.activeMatchingStageId || null,
                    selectedOptionId: CompositeActivityScreen.selectedOptionId || null
                },
                matching: matching ? {
                    kind: "matching",
                    state: JSON.parse(JSON.stringify(matching))
                } : null
            };
        }

        if (engineName === "matching" || engineName === "MatchingEngine") {
            if (typeof engine.getSessionState !== "function") return null;
            const state = engine.getSessionState();
            if (!state || state.type !== "matching") return null;
            return {
                kind: "matching",
                activity: engine.activity || activity,
                state: JSON.parse(JSON.stringify(state))
            };
        }

        if (engineName === "DictationEngine" || engineName === "dictation") {
            if (typeof engine.getSessionState === "function") {
                const state = engine.getSessionState();
                if (!state) return null;
                return {
                    kind: "dictation",
                    activity: engine.activity || activity,
                    content: engine.content ? JSON.parse(JSON.stringify(engine.content)) : null,
                    state: JSON.parse(JSON.stringify(state))
                };
            }
            return null;
        }

        if (typeof engine.getSessionState === "function") {
            return engine.getSessionState();
        }

        if (engineName === "QuizEngine" || engineName === "quiz") {
            return {
                kind: "quiz",
                activity: engine.activity || activity,
                state: { ...(engine.state || {}) },
                questions: Array.isArray(engine.questions) ? JSON.parse(JSON.stringify(engine.questions)) : [],
                currentQuestion: Number(engine.currentQuestion || 0),
                score: Number(typeof ScoreManager !== "undefined" ? ScoreManager.score || 0 : 0),
                correct: Number(typeof ScoreManager !== "undefined" ? ScoreManager.correct || 0 : 0),
                wrong: Number(typeof ScoreManager !== "undefined" ? ScoreManager.wrong || 0 : 0)
            };
        }

        if (engineName === "MemoryEngine" || engineName === "memory") {
            return {
                kind: "memory",
                activity: engine.activity || activity,
                cards: Array.isArray(engine.cards) ? JSON.parse(JSON.stringify(engine.cards)) : [],
                firstCardId: engine.firstCard && engine.firstCard.id !== undefined ? engine.firstCard.id : null,
                secondCardId: engine.secondCard && engine.secondCard.id !== undefined ? engine.secondCard.id : null,
                lockBoard: !!engine.lockBoard,
                matchedPairs: Number(engine.matchedPairs || 0),
                moves: Number(engine.moves || 0),
                totalPairs: Number(engine.totalPairs || 0),
                finished: !!engine.finished,
                finishPending: !!engine.finishPending,
                finishDueAt: engine.finishDueAt === null || engine.finishDueAt === undefined
                    ? null : Number(engine.finishDueAt),
                mismatchPending: !!engine.mismatchPending,
                mismatchDueAt: engine.mismatchDueAt === null || engine.mismatchDueAt === undefined
                    ? null : Number(engine.mismatchDueAt),
                score: Number(typeof ScoreManager !== "undefined" ? ScoreManager.score || 0 : 0),
                correct: Number(typeof ScoreManager !== "undefined" ? ScoreManager.correct || 0 : 0),
                wrong: Number(typeof ScoreManager !== "undefined" ? ScoreManager.wrong || 0 : 0)
            };
        }

        if (engineName === "PuzzleEngine" || engineName === "puzzle") {
            return {
                kind: "puzzle",
                activity: engine.activity || activity,
                state: { ...(engine.state || {}) },
                puzzle: engine.puzzle ? JSON.parse(JSON.stringify(engine.puzzle)) : null,
                items: Array.isArray(engine.items) ? JSON.parse(JSON.stringify(engine.items)) : [],
                userAnswer: engine.userAnswer,
                moves: Number(engine.moves || 0)
            };
        }

        return null;
    },

    begin(activity) {
        if (!activity || typeof activity.id !== "string" || !activity.id) return null;

        const key = this.storageKey();
        const profileId = typeof ProfileContext !== "undefined" &&
            typeof ProfileContext.getStudentId === "function"
            ? ProfileContext.getStudentId()
            : null;
        if (!key || typeof profileId !== "string" || !profileId ||
            typeof SaveManager === "undefined" ||
            typeof SaveManager.readRaw !== "function" ||
            typeof SaveManager.writeRaw !== "function" ||
            typeof SaveManager.restoreRaw !== "function") {
            console.error("ActivitySessionManager: A valid profile-scoped raw storage contract is required.");
            return null;
        }

        if (
            this.currentSession &&
            this.currentSession.activityId === activity.id &&
            this.currentSession.status === "active"
        ) {
            this.gameplayActive = true;
            document.body.classList.add("activity-playing");
            return this.currentSession;
        }

        const rawSnapshot = SaveManager.readRaw(key);
        if (!rawSnapshot || rawSnapshot.ok !== true) return null;

        // Never replace malformed, unsupported, or foreign-profile data.
        if (rawSnapshot.exists) {
            if (typeof rawSnapshot.value !== "string") return null;
            let existing;
            try { existing = JSON.parse(rawSnapshot.value); } catch (_) { return null; }
            if (!this.validateSession(existing)) return null;
            if (existing.activityId === activity.id && existing.status === "resumable") {
                this.currentSession = existing;
                return existing;
            }
        }

        let sessionId;
        try {
            sessionId = this.generateSessionId();
        } catch (error) {
            console.error("ActivitySessionManager: Secure session identity could not be generated.", error);
            return null;
        }

        const activityType = this.type(activity);
        if (typeof activityType !== "string" || !activityType) return null;
        const now = Date.now();
        const session = {
            version: this.VERSION,
            schemaVersion: this.SCHEMA_VERSION,
            id: sessionId,
            profileId,
            activityId: activity.id,
            activityType,
            status: "active",
            startedAt: now,
            updatedAt: now,
            engineState: null
        };
        const serialized = JSON.stringify(session);
        let writeAttempted = false;

        const rollback = () => {
            if (!writeAttempted) return true;
            try {
                if (!SaveManager.restoreRaw(key, rawSnapshot)) return false;
                const verified = SaveManager.readRaw(key);
                return !!verified && verified.ok === true &&
                    verified.exists === rawSnapshot.exists &&
                    verified.value === rawSnapshot.value;
            } catch (error) {
                console.error("ActivitySessionManager: Session creation rollback failed.", error);
                return false;
            }
        };

        try {
            writeAttempted = true;
            if (SaveManager.writeRaw(key, serialized) !== true) {
                if (!rollback()) console.error("ActivitySessionManager: Session creation rollback incomplete.");
                return null;
            }
            const readBack = SaveManager.readRaw(key);
            if (!readBack || readBack.ok !== true || !readBack.exists || readBack.value !== serialized) {
                if (!rollback()) console.error("ActivitySessionManager: Session creation rollback incomplete.");
                return null;
            }
            const verified = JSON.parse(readBack.value);
            if (verified.id !== session.id || verified.profileId !== profileId ||
                verified.activityId !== activity.id || verified.activityType !== activityType ||
                verified.status !== "active" || verified.engineState !== null ||
                verified.version !== this.VERSION || verified.schemaVersion !== this.SCHEMA_VERSION) {
                if (!rollback()) console.error("ActivitySessionManager: Session creation rollback incomplete.");
                return null;
            }

            this.currentSession = session;
            this.gameplayActive = true;
            document.body.classList.add("activity-playing");
            return session;
        } catch (error) {
            if (!rollback()) console.error("ActivitySessionManager: Session creation rollback incomplete.");
            console.error("ActivitySessionManager: Session creation failed.", error);
            return null;
        }
    },

    capture(status) {
        const activity = typeof ActivityManager !== "undefined" ? ActivityManager.getCurrent() : null;
        if (!activity || !activity.id) return false;

        let session = this.currentSession;
        if (!session || session.activityId !== activity.id) session = this.begin(activity);
        if (!session) return false;
        try { session = JSON.parse(JSON.stringify(session)); }
        catch (error) { return false; }

        const state = this.snapshot(activity);
        if (!state) return false;

        session.activityId = activity.id;
        session.activityType = this.type(activity);
        session.engineState = state;
        session.status = status || "resumable";

        return this.save(session);
    },

    exit() {
        if (!this.capture("resumable")) return false;

        this.gameplayActive = false;
        document.body.classList.remove("activity-playing");
        this.hideOverlay();
        this.removeExitControl();

        if (typeof ActivityManager !== "undefined" && typeof ActivityManager.resetRuntime === "function") {
            ActivityManager.resetRuntime();
        }

        EventManager.emit("activityExited", this.currentSession);

        // Return directly to the dashboard through the platform navigation
        // controller so the dashboard history and active navigation stay in sync.
        if (typeof Navigation !== "undefined" && typeof Navigation.openDashboard === "function") {
            Navigation.openDashboard();
        } else if (typeof DashboardController !== "undefined" && typeof DashboardController.open === "function") {
            DashboardController.open();
        } else if (typeof Screen !== "undefined" && typeof Screen.showHome === "function") {
            Screen.showHome();
        } else if (typeof App !== "undefined" && typeof App.goHome === "function") {
            App.goHome();
        }

        return true;
    },

    getResumable(activityId) {
        const session = this.load();
        if (!session || session.status !== "resumable" || !session.engineState) return null;
        if (activityId && session.activityId !== activityId) return null;
        return session;
    },

    async resumeQuizTransactional(activity, session, rawSnapshot) {
        const key = this.storageKey();
        const engine = this.getEngine("QuizEngine");
        if (!key || !engine || typeof engine.getQuestion !== "function" ||
            typeof QuizScreen === "undefined" || typeof QuizScreen.show !== "function" ||
            typeof ScoreManager === "undefined" ||
            !rawSnapshot || rawSnapshot.ok !== true || rawSnapshot.exists !== true ||
            typeof rawSnapshot.value !== "string") return false;
        const app = document.getElementById("app");
        if (!app) return false;

        const previous = {
            currentSession: this.currentSession,
            gameplayActive: this.gameplayActive,
            activity: engine.activity,
            questions: engine.questions,
            currentQuestion: engine.currentQuestion,
            state: engine.state,
            score: ScoreManager.score,
            correct: ScoreManager.correct,
            wrong: ScoreManager.wrong,
            screenLock: QuizScreen.isLocked,
            appMarkup: app.innerHTML,
            currentActivity: ActivityManager.currentActivity,
            activityState: ActivityState.current,
            bodyPlaying: document.body.classList.contains("activity-playing"),
            exitNode: document.getElementById(this.exitControlId)
        };
        const exitParent = previous.exitNode ? previous.exitNode.parentNode : null;
        const exitNext = previous.exitNode ? previous.exitNode.nextSibling : null;
        const candidate = JSON.parse(JSON.stringify(session));
        let storageWriteAttempted = false;

        const rollback = () => {
            const failures = [];
            try {
                engine.activity = previous.activity;
                engine.questions = previous.questions;
                engine.currentQuestion = previous.currentQuestion;
                engine.state = previous.state;
                ScoreManager.score = previous.score;
                ScoreManager.correct = previous.correct;
                ScoreManager.wrong = previous.wrong;
                if (previous.screenLock !== undefined) QuizScreen.isLocked = previous.screenLock;
                app.innerHTML = previous.appMarkup;
            } catch (error) { failures.push("engine-score-screen"); }
            try {
                ActivityManager.currentActivity = previous.currentActivity;
                ActivityState.current = previous.activityState;
                this.currentSession = previous.currentSession;
                this.gameplayActive = previous.gameplayActive;
                document.body.classList.toggle("activity-playing", previous.bodyPlaying);
                const currentExit = document.getElementById(this.exitControlId);
                if (currentExit) currentExit.remove();
                if (previous.exitNode && exitParent) {
                    exitParent.insertBefore(previous.exitNode,
                        exitNext && exitNext.parentNode === exitParent ? exitNext : null);
                }
            } catch (error) { failures.push("runtime-publication"); }
            if (storageWriteAttempted) {
                try {
                    if (!SaveManager.restoreRaw(key, rawSnapshot)) throw new Error("raw restore returned false");
                    const verified = SaveManager.readRaw(key);
                    if (!verified.ok || verified.exists !== rawSnapshot.exists ||
                        verified.value !== rawSnapshot.value) throw new Error("raw restore verification mismatch");
                } catch (error) { failures.push("persisted-session"); }
            }
            return failures;
        };

        this.restoringSession = true;
        try {
            const data = candidate.engineState;
            if (!data || data.kind !== "quiz" || !Array.isArray(data.questions) ||
                !data.questions.length || !Number.isInteger(data.currentQuestion) ||
                data.currentQuestion < 0 || data.currentQuestion >= data.questions.length) return false;

            const preparedEngine = Object.create(engine);
            preparedEngine.activity = activity;
            preparedEngine.questions = JSON.parse(JSON.stringify(data.questions));
            preparedEngine.currentQuestion = data.currentQuestion;
            preparedEngine.state = { ...(data.state || {}), started: true, isFinished: false };
            const question = preparedEngine.getQuestion();
            if (!question) return false;

            candidate.status = "active";
            candidate.updatedAt = Date.now();
            const serialized = JSON.stringify(candidate);
            storageWriteAttempted = true;
            if (SaveManager.writeRaw(key, serialized) !== true) {
                const failures = rollback();
                if (failures.length) console.error("Quiz resume rollback incomplete", failures);
                return false;
            }
            const readBack = SaveManager.readRaw(key);
            if (!readBack.ok || !readBack.exists || readBack.value !== serialized) {
                const failures = rollback();
                if (failures.length) console.error("Quiz resume rollback incomplete", failures);
                return false;
            }
            const verified = JSON.parse(readBack.value);
            if (!this.validateSession(verified) || verified.id !== candidate.id ||
                verified.status !== "active" || verified.activityType !== candidate.activityType) {
                const failures = rollback();
                if (failures.length) console.error("Quiz resume rollback incomplete", failures);
                return false;
            }

            engine.activity = preparedEngine.activity;
            engine.questions = preparedEngine.questions;
            engine.currentQuestion = preparedEngine.currentQuestion;
            engine.state = preparedEngine.state;
            ScoreManager.score = Number(data.score || 0);
            ScoreManager.correct = Number(data.correct || 0);
            ScoreManager.wrong = Number(data.wrong || 0);

            this.activateRestoredActivity(activity);
            this.currentSession = candidate;
            this.gameplayActive = true;
            QuizScreen.reset();
            QuizScreen.show({
                title: activity.title,
                activityId: activity.id,
                activityGroup: activity.group,
                score: ScoreManager.score,
                currentQuestion: engine.currentQuestion + 1,
                totalQuestions: engine.questions.filter(item => !item.optional).length,
                question
            });
            if (!app.querySelector(".quizScreen")) throw new Error("Quiz screen was not rendered");
            this.installExitControl();
            if (!document.getElementById(this.exitControlId)) throw new Error("Quiz exit control was not published");

            try { EventManager.emit("activityResumed", candidate); }
            catch (error) { console.error("Quiz activityResumed delivery failed after commit", error); }
            console.log("ActivitySessionManager: Quiz session transaction committed", {
                activityId: candidate.activityId,
                sessionId: candidate.id
            });
            return true;
        } catch (error) {
            const failures = rollback();
            console.error("Quiz resume transaction failed", error, failures);
            return false;
        } finally {
            this.restoringSession = false;
        }
    },

    async resumeDictationTransactional(activity, session, rawSnapshot) {
        const key = this.storageKey();
        const engine = this.getEngine("DictationEngine");
        if (!key || !engine || typeof engine.restoreSession !== "function" ||
            !rawSnapshot || rawSnapshot.ok !== true || rawSnapshot.exists !== true ||
            typeof rawSnapshot.value !== "string" ||
            typeof DictationScreen === "undefined" || typeof DictationScreen.render !== "function") return false;

        const app = document.getElementById("app");
        if (!app) return false;
        const previous = {
            currentSession: this.currentSession,
            gameplayActive: this.gameplayActive,
            activity: engine.activity,
            content: engine.content,
            state: engine.state,
            runToken: engine.runToken,
            finishAuthorized: engine.finishAuthorized,
            currentActivity: ActivityManager.currentActivity,
            activityState: ActivityState.current,
            bodyPlaying: document.body.classList.contains("activity-playing"),
            appMarkup: app.innerHTML,
            exitNode: document.getElementById(this.exitControlId)
        };
        const exitParent = previous.exitNode ? previous.exitNode.parentNode : null;
        const exitNext = previous.exitNode ? previous.exitNode.nextSibling : null;
        const candidate = JSON.parse(JSON.stringify(session));
        let storageWriteAttempted = false;
        let screenRenderAttempted = false;

        const rollback = () => {
            const failures = [];
            try {
                engine.activity = previous.activity;
                engine.content = previous.content;
                engine.state = previous.state;
                engine.runToken = previous.runToken;
                engine.finishAuthorized = previous.finishAuthorized;
                app.innerHTML = previous.appMarkup;
                if (screenRenderAttempted && previous.state) DictationScreen.render(engine.getState());
            } catch (error) { failures.push("engine-and-screen"); }
            try {
                ActivityManager.currentActivity = previous.currentActivity;
                ActivityState.current = previous.activityState;
                this.currentSession = previous.currentSession;
                this.gameplayActive = previous.gameplayActive;
                document.body.classList.toggle("activity-playing", previous.bodyPlaying);
                const currentExit = document.getElementById(this.exitControlId);
                if (currentExit) currentExit.remove();
                if (previous.exitNode && exitParent) {
                    exitParent.insertBefore(previous.exitNode,
                        exitNext && exitNext.parentNode === exitParent ? exitNext : null);
                }
            } catch (error) { failures.push("runtime-publication"); }
            if (storageWriteAttempted) {
                try {
                    if (!SaveManager.restoreRaw(key, rawSnapshot)) throw new Error("raw restore returned false");
                    const verified = SaveManager.readRaw(key);
                    if (!verified.ok || verified.exists !== rawSnapshot.exists ||
                        verified.value !== rawSnapshot.value) throw new Error("raw restore verification mismatch");
                } catch (error) { failures.push("persisted-session"); }
            }
            return failures;
        };

        this.restoringSession = true;
        try {
            const data = candidate.engineState;
            if (!data || data.kind !== "dictation") return false;

            const preparedEngine = Object.create(engine);
            preparedEngine.activity = activity;
            preparedEngine.content = data.content
                ? JSON.parse(JSON.stringify(data.content))
                : (typeof DictationProvider !== "undefined" && typeof DictationProvider.getContent === "function"
                    ? DictationProvider.getContent(preparedEngine.activity)
                    : null);
            if (!preparedEngine.content || !Array.isArray(preparedEngine.content.questions) ||
                !preparedEngine.content.questions.length ||
                preparedEngine.restoreSession(data.state) !== true) return false;

            candidate.status = "active";
            candidate.updatedAt = Date.now();
            const serialized = JSON.stringify(candidate);
            storageWriteAttempted = true;
            if (SaveManager.writeRaw(key, serialized) !== true) {
                const failures = rollback();
                if (failures.length) console.error("Dictation resume rollback incomplete", failures);
                return false;
            }
            const readBack = SaveManager.readRaw(key);
            if (!readBack.ok || !readBack.exists || readBack.value !== serialized) {
                const failures = rollback();
                if (failures.length) console.error("Dictation resume rollback incomplete", failures);
                return false;
            }
            const verified = JSON.parse(readBack.value);
            if (!this.validateSession(verified) || verified.id !== candidate.id ||
                verified.status !== "active" || verified.activityType !== candidate.activityType) {
                const failures = rollback();
                if (failures.length) console.error("Dictation resume rollback incomplete", failures);
                return false;
            }

            engine.activity = preparedEngine.activity;
            engine.content = preparedEngine.content;
            engine.state = preparedEngine.state;
            this.activateRestoredActivity(activity);
            this.currentSession = candidate;
            this.gameplayActive = true;
            screenRenderAttempted = true;
            DictationScreen.render(engine.getState());
            this.installExitControl();
            if (!document.getElementById(this.exitControlId)) {
                throw new Error("Dictation exit control was not published");
            }

            try { EventManager.emit("activityResumed", candidate); }
            catch (error) { console.error("Dictation activityResumed delivery failed after commit", error); }
            console.log("ActivitySessionManager: Dictation session transaction committed", {
                activityId: candidate.activityId,
                sessionId: candidate.id
            });
            return true;
        } catch (error) {
            const failures = rollback();
            console.error("Dictation resume transaction failed", error, failures);
            return false;
        } finally {
            this.restoringSession = false;
        }
    },

    async resumeWordPuzzleTransactional(activity, session, rawSnapshot) {
        const key = this.storageKey();
        const engine = this.getEngine("WordPuzzleEngine");
        if (!key || !engine || typeof engine.restoreSession !== "function" ||
            !rawSnapshot || rawSnapshot.ok !== true || rawSnapshot.exists !== true ||
            typeof rawSnapshot.value !== "string") return false;

        const previous = {
            currentSession: this.currentSession,
            gameplayActive: this.gameplayActive,
            activity: engine.activity,
            engineState: engine.state,
            round: engine.round,
            currentActivity: ActivityManager.currentActivity,
            activityState: ActivityState.current,
            bodyPlaying: document.body.classList.contains("activity-playing"),
            exitNode: document.getElementById(this.exitControlId)
        };
        const exitNode = previous.exitNode;
        const exitParent = previous.exitNode ? previous.exitNode.parentNode : null;
        const exitNext = previous.exitNode ? previous.exitNode.nextSibling : null;
        const candidate = JSON.parse(JSON.stringify(session));
        let storageWriteAttempted = false;

        const rollback = () => {
            const failures = [];
            try {
                engine.activity = previous.activity;
                engine.state = previous.engineState;
                engine.round = previous.round;
            } catch (error) { failures.push("engine"); }
            try {
                ActivityManager.currentActivity = previous.currentActivity;
                ActivityState.current = previous.activityState;
                this.currentSession = previous.currentSession;
                this.gameplayActive = previous.gameplayActive;
                document.body.classList.toggle("activity-playing", previous.bodyPlaying);
                const currentExit = document.getElementById(this.exitControlId);
                if (currentExit) currentExit.remove();
                if (exitNode && exitParent) {
                    exitParent.insertBefore(exitNode, exitNext && exitNext.parentNode === exitParent ? exitNext : null);
                }
            } catch (error) { failures.push("runtime-publication"); }
            if (storageWriteAttempted) {
                try {
                    if (!SaveManager.restoreRaw(key, rawSnapshot)) throw new Error("raw restore returned false");
                    const verified = SaveManager.readRaw(key);
                    if (!verified.ok || verified.exists !== rawSnapshot.exists ||
                        verified.value !== rawSnapshot.value) throw new Error("raw restore verification mismatch");
                } catch (error) { failures.push("persisted-session"); }
            }
            return failures;
        };

        this.restoringSession = true;
        try {
            // Prepare the saved state on an isolated engine facade. restoreSession()
            // writes only to this facade; the live engine remains untouched until
            // the durable storage snapshot has passed exact read-back verification.
            const engineData = candidate.engineState;
            if (!engineData || engineData.kind !== "wordPuzzle" ||
                typeof engine.restoreSession !== "function") {
                const failures = rollback();
                if (failures.length) console.error("WordPuzzle resume rollback incomplete", failures);
                return false;
            }
            const preparedEngine = Object.create(engine);
            preparedEngine.activity = engine.activity;
            preparedEngine.state = engine.state;
            preparedEngine.round = engine.round;
            if (preparedEngine.restoreSession(engineData, { emitReady: false }) !== true) {
                const failures = rollback();
                if (failures.length) console.error("WordPuzzle resume rollback incomplete", failures);
                return false;
            }
            preparedEngine.activity = activity;

            candidate.status = "active";
            candidate.updatedAt = Date.now();
            const serialized = JSON.stringify(candidate);
            storageWriteAttempted = true;
            if (SaveManager.writeRaw(key, serialized) !== true) {
                const failures = rollback();
                if (failures.length) console.error("WordPuzzle resume rollback incomplete", failures);
                return false;
            }
            const readBack = SaveManager.readRaw(key);
            if (!readBack.ok || !readBack.exists || readBack.value !== serialized) {
                const failures = rollback();
                if (failures.length) console.error("WordPuzzle resume rollback incomplete", failures);
                return false;
            }
            let verified;
            try { verified = JSON.parse(readBack.value); } catch (_) { verified = null; }
            if (!verified || verified.id !== candidate.id || verified.profileId !== candidate.profileId ||
                verified.activityId !== candidate.activityId || verified.status !== "active" ||
                verified.activityType !== "WordPuzzleEngine") {
                const failures = rollback();
                if (failures.length) console.error("WordPuzzle resume rollback incomplete", failures);
                return false;
            }

            // Commit the prepared engine only after persistence is durable and verified.
            engine.activity = preparedEngine.activity;
            engine.state = preparedEngine.state;
            engine.round = preparedEngine.round;

            this.activateRestoredActivity(activity);
            this.currentSession = candidate;
            this.gameplayActive = true;
            this.installExitControl();
            if (!document.getElementById(this.exitControlId)) {
                throw new Error("WordPuzzle exit control was not published");
            }

            try { if (typeof engine.emitReady === "function") engine.emitReady(); }
            catch (error) { console.error("WordPuzzle activityReady delivery failed after commit", error); }
            try { EventManager.emit("activityResumed", candidate); }
            catch (error) { console.error("WordPuzzle activityResumed delivery failed after commit", error); }

            console.log("ActivitySessionManager: WordPuzzle session transaction committed", {
                activityId: candidate.activityId,
                sessionId: candidate.id
            });
            return true;
        } catch (error) {
            const failures = rollback();
            console.error("WordPuzzle resume transaction failed", error, failures);
            return false;
        } finally {
            this.restoringSession = false;
        }
    },

    async resume(activityId) {
        // WordPuzzle reads the persisted candidate without publishing it into currentSession.
        const key = this.storageKey();
        if (key && typeof SaveManager !== "undefined" && typeof SaveManager.readRaw === "function") {
            const raw = SaveManager.readRaw(key);
            if (!raw || raw.ok !== true) return false;
            if (raw.exists && typeof raw.value === "string") {
                let stored = null;
                try { stored = JSON.parse(raw.value); } catch (_) { return false; }
                // An existing but invalid or non-resumable snapshot is terminal.
                // Never fall through to load(), which would publish null/invalid state.
                if (!this.validateSession(stored) || stored.status !== "resumable" ||
                    (activityId && stored.activityId !== activityId)) return false;
                if (this.validateSession(stored) && stored.status === "resumable" &&
                    (!activityId || stored.activityId === activityId) &&
                    (stored.activityType === "QuizEngine" || stored.activityType === "quiz")) {
                    if (typeof App === "undefined" || typeof App.resolveActivityById !== "function") return false;
                    const quizActivity = App.resolveActivityById(stored.activityId);
                    if (!quizActivity || quizActivity.id !== stored.activityId ||
                        this.type(quizActivity) !== stored.activityType) return false;
                    return this.resumeQuizTransactional(quizActivity, stored, raw);
                }
                if (this.validateSession(stored) && stored.status === "resumable" &&
                    (!activityId || stored.activityId === activityId) &&
                    (stored.activityType === "DictationEngine" || stored.activityType === "dictation")) {
                    if (typeof App === "undefined" || typeof App.resolveActivityById !== "function") return false;
                    const dictationActivity = App.resolveActivityById(stored.activityId);
                    if (!dictationActivity || dictationActivity.id !== stored.activityId ||
                        this.type(dictationActivity) !== stored.activityType) return false;
                    return this.resumeDictationTransactional(dictationActivity, stored, raw);
                }
                if (this.validateSession(stored) && stored.status === "resumable" &&
                    (!activityId || stored.activityId === activityId) &&
                    (stored.activityType === "WordPuzzleEngine" || stored.activityType === "wordPuzzle")) {
                    if (typeof App === "undefined" || typeof App.resolveActivityById !== "function") return false;
                    const wordPuzzleActivity = App.resolveActivityById(stored.activityId);
                    if (!wordPuzzleActivity || wordPuzzleActivity.id !== stored.activityId ||
                        this.type(wordPuzzleActivity) !== stored.activityType) return false;
                    return this.resumeWordPuzzleTransactional(wordPuzzleActivity, stored, raw);
                }
            }
        }

        const previousCurrentSession = this.currentSession;
        const session = this.getResumable(activityId);
        this.currentSession = previousCurrentSession;
        if (!session) return false;

        if (typeof App === "undefined" || typeof App.resolveActivityById !== "function") return false;
        const activity = App.resolveActivityById(session.activityId);
        if (!activity || activity.id !== session.activityId || this.type(activity) !== session.activityType) return false;

        const legacyStorageKey = this.storageKey();
        const engine = this.getEngine(session.activityType);
        if (!legacyStorageKey || !engine || typeof SaveManager.readRaw !== "function" ||
            typeof SaveManager.writeRaw !== "function" || typeof SaveManager.restoreRaw !== "function") return false;
        const rawSnapshot = SaveManager.readRaw(legacyStorageKey);
        if (!rawSnapshot || rawSnapshot.ok !== true || !rawSnapshot.exists ||
            typeof rawSnapshot.value !== "string") return false;

        const app = document.getElementById("app");
        const previous = {
            currentSession: previousCurrentSession,
            gameplayActive: this.gameplayActive,
            engine: {},
            score: typeof ScoreManager !== "undefined" ? {} : null,
            screens: {},
            jigsaw: {},
            currentActivity: ActivityManager.currentActivity,
            activityState: ActivityState.current,
            bodyPlaying: document.body.classList.contains("activity-playing"),
            appMarkup: app ? app.innerHTML : null,
            exitNode: document.getElementById(this.exitControlId)
        };
        Object.keys(engine).forEach(name => { previous.engine[name] = engine[name]; });
        previous.matchingEngine = {};
        if (typeof MatchingEngine !== "undefined") {
            Object.keys(MatchingEngine).forEach(name => { previous.matchingEngine[name] = MatchingEngine[name]; });
        }
        if (previous.score) Object.keys(ScoreManager).forEach(name => { previous.score[name] = ScoreManager[name]; });
        ["QuizScreen", "MemoryScreen", "PuzzleScreen", "ClassificationScreen", "DictationScreen", "MatchingScreen", "CompositeActivityScreen"].forEach(name => {
            const screen = typeof window !== "undefined" ? window[name] : null;
            if (!screen) return;
            previous.screens[name] = {};
            Object.keys(screen).forEach(keyName => { previous.screens[name][keyName] = screen[keyName]; });
        });
        ["JigsawPuzzle", "JigsawImagePuzzle", "JigsawWordPuzzle"].forEach(name => {
            const component = typeof window !== "undefined" ? window[name] : null;
            if (component) previous.jigsaw[name] = component.state;
        });
        const exitParent = previous.exitNode ? previous.exitNode.parentNode : null;
        const exitNext = previous.exitNode ? previous.exitNode.nextSibling : null;
        const candidate = JSON.parse(JSON.stringify(session));
        let storageWriteAttempted = false;

        const rollback = () => {
            const failures = [];
            try {
                Object.keys(engine).forEach(name => {
                    if (!Object.prototype.hasOwnProperty.call(previous.engine, name)) delete engine[name];
                });
                Object.assign(engine, previous.engine);
                if (typeof MatchingEngine !== "undefined") {
                    Object.keys(MatchingEngine).forEach(name => {
                        if (!Object.prototype.hasOwnProperty.call(previous.matchingEngine, name)) delete MatchingEngine[name];
                    });
                    Object.assign(MatchingEngine, previous.matchingEngine);
                }
                if (previous.score) Object.assign(ScoreManager, previous.score);
                Object.keys(previous.screens).forEach(name => {
                    const screen = window[name];
                    if (screen) Object.assign(screen, previous.screens[name]);
                });
                Object.keys(previous.jigsaw).forEach(name => {
                    if (window[name]) window[name].state = previous.jigsaw[name];
                });
                if (app && previous.appMarkup !== null) app.innerHTML = previous.appMarkup;
            } catch (error) { failures.push("engine-score-screen"); }
            try {
                ActivityManager.currentActivity = previous.currentActivity;
                ActivityState.current = previous.activityState;
                this.currentSession = previous.currentSession;
                this.gameplayActive = previous.gameplayActive;
                document.body.classList.toggle("activity-playing", previous.bodyPlaying);
                const currentExit = document.getElementById(this.exitControlId);
                if (currentExit) currentExit.remove();
                if (previous.exitNode && exitParent) {
                    exitParent.insertBefore(previous.exitNode,
                        exitNext && exitNext.parentNode === exitParent ? exitNext : null);
                }
            } catch (error) { failures.push("runtime-publication"); }
            if (storageWriteAttempted) {
                try {
                    if (!SaveManager.restoreRaw(legacyStorageKey, rawSnapshot)) throw new Error("raw restore returned false");
                    const verified = SaveManager.readRaw(legacyStorageKey);
                    if (!verified.ok || verified.exists !== rawSnapshot.exists ||
                        verified.value !== rawSnapshot.value) throw new Error("raw restore verification mismatch");
                } catch (error) { failures.push("persisted-session"); }
            }
            return failures;
        };

        this.restoringSession = true;
        try {
            if (await this.restoreEngine(activity, candidate) !== true) {
                const failures = rollback();
                if (failures.length) console.error("Activity resume rollback incomplete", failures);
                return false;
            }

            candidate.status = "active";
            candidate.updatedAt = Date.now();
            const serialized = JSON.stringify(candidate);
            storageWriteAttempted = true;
            if (SaveManager.writeRaw(legacyStorageKey, serialized) !== true) {
                const failures = rollback();
                if (failures.length) console.error("Activity resume rollback incomplete", failures);
                return false;
            }
            const readBack = SaveManager.readRaw(legacyStorageKey);
            if (!readBack.ok || !readBack.exists || readBack.value !== serialized) {
                const failures = rollback();
                if (failures.length) console.error("Activity resume rollback incomplete", failures);
                return false;
            }
            const verified = JSON.parse(readBack.value);
            if (!this.validateSession(verified) || verified.id !== candidate.id ||
                verified.profileId !== candidate.profileId || verified.activityId !== candidate.activityId ||
                verified.activityType !== candidate.activityType || verified.status !== "active") {
                const failures = rollback();
                if (failures.length) console.error("Activity resume rollback incomplete", failures);
                return false;
            }

            this.activateRestoredActivity(activity);
            this.currentSession = candidate;
            this.gameplayActive = true;
            this.installExitControl();
            if (!document.getElementById(this.exitControlId)) {
                throw new Error("Activity resume exit control was not published");
            }
            try { EventManager.emit("activityResumed", candidate); }
            catch (error) { console.error("Activity resume event delivery failed after commit", error); }

            if (candidate.activityType === "MemoryEngine" || candidate.activityType === "memory") {
                if (engine.finishPending && typeof engine.scheduleFinish === "function") engine.scheduleFinish();
                if (engine.mismatchPending && typeof engine.scheduleMismatch === "function") engine.scheduleMismatch();
            }

            console.log("ActivitySessionManager: Transactional session restored", {
                activityId: candidate.activityId,
                activityType: candidate.activityType
            });
            return true;
        } catch (error) {
            const failures = rollback();
            console.error("Activity resume transaction failed", error, failures);
            return false;
        } finally {
            this.restoringSession = false;
        }
    },

    activateRestoredActivity(activity) {
        ActivityManager.currentActivity = activity;
        ActivityState.set("started");
        ActivityState.set("playing");
        document.body.classList.add("activity-playing");
    },

    async restoreEngine(activity, session) {
        const data = session && session.engineState;
        const engineName = (session && session.activityType) || this.type(activity);
        const engine = this.getEngine(engineName);

        if (!engine || !data) return false;

        // Restore never calls engine.start(). Do not publish global activity
        // state until the engine has accepted its saved snapshot.
        if (data.kind === "composite" && engineName === "composite") {
            if (typeof engine.restoreSession !== "function" ||
                typeof CompositeActivityScreen === "undefined" ||
                typeof CompositeActivityScreen.render !== "function" ||
                typeof MatchingEngine === "undefined" ||
                typeof MatchingScreen === "undefined" || typeof MatchingScreen.show !== "function" ||
                !data.state || !data.screen || !document.getElementById("app")) return false;

            const matchingEngine = MatchingEngine;
            const priorMatching = {};
            Object.keys(matchingEngine).forEach(name => { priorMatching[name] = matchingEngine[name]; });
            const rollbackMatching = () => {
                Object.keys(matchingEngine).forEach(name => {
                    if (!Object.prototype.hasOwnProperty.call(priorMatching, name)) delete matchingEngine[name];
                });
                Object.assign(matchingEngine, priorMatching);
            };
            try {
                if (engine.restoreSession(data.state) !== true) return false;
                CompositeActivityScreen.activity = activity;
                CompositeActivityScreen.state = engine.getState();
                CompositeActivityScreen.activeMatchingStageId = data.screen.activeMatchingStageId;
                CompositeActivityScreen.selectedOptionId = data.screen.selectedOptionId;
                const stage = engine.getCurrentStage();
                if (stage && stage.interaction === "matching") {
                    const child = data.matching && data.matching.state;
                    const childActivity = child && child.activity;
                    if (!child || !childActivity || childActivity.id !== activity.id + "::" + stage.id ||
                        matchingEngine.restoreSession(child) !== true) {
                        rollbackMatching();
                        return false;
                    }
                    MatchingScreen.currentActivityId = childActivity.id;
                    MatchingScreen.completedConnectionPaths = {};
                    MatchingScreen.lastMessage = "";
                    MatchingScreen.lastMessageType = "";
                    MatchingScreen.show(matchingEngine.getState());
                    if (!document.getElementById("app").querySelector(".matchingScreen")) {
                        rollbackMatching();
                        return false;
                    }
                } else {
                    if (data.matching !== null) {
                        rollbackMatching();
                        return false;
                    }
                    CompositeActivityScreen.render();
                    if (!document.getElementById("app").querySelector(".compositeActivityScreen")) {
                        rollbackMatching();
                        return false;
                    }
                }
                return true;
            } catch (error) {
                rollbackMatching();
                throw error;
            }
        }

        if (data.kind === "matching" && (engineName === "MatchingEngine" || engineName === "matching")) {
            if (typeof engine.restoreSession !== "function" ||
                typeof MatchingScreen === "undefined" || typeof MatchingScreen.show !== "function" ||
                typeof document === "undefined" || !document.getElementById("app") ||
                !data.state || data.state.type !== "matching") return false;

            const previousEngineState = {};
            Object.keys(engine).forEach(name => { previousEngineState[name] = engine[name]; });
            const previousScreenState = {};
            Object.keys(MatchingScreen).forEach(name => { previousScreenState[name] = MatchingScreen[name]; });
            const app = document.getElementById("app");
            const previousMarkup = app.innerHTML;
            const rollback = () => {
                Object.keys(engine).forEach(name => {
                    if (!Object.prototype.hasOwnProperty.call(previousEngineState, name)) delete engine[name];
                });
                Object.assign(engine, previousEngineState);
                Object.assign(MatchingScreen, previousScreenState);
                app.innerHTML = previousMarkup;
            };

            try {
                if (!engine.restoreSession(data.state)) {
                    rollback();
                    return false;
                }
                MatchingScreen.currentActivityId = activity.id;
                MatchingScreen.completedConnectionPaths = {};
                MatchingScreen.lastMessage = "";
                MatchingScreen.lastMessageType = "";
                MatchingScreen.show(engine.getState());
                if (!app.querySelector(".matchingScreen")) {
                    rollback();
                    return false;
                }
            } catch (error) {
                rollback();
                throw error;
            }
            return true;
        }

        if (data.kind === "dictation" && (engineName === "DictationEngine" || engineName === "dictation")) {
            if (!data.state || typeof engine.restoreSession !== "function") return false;

            const previousEngineState = {
                activity: engine.activity,
                content: engine.content,
                state: engine.state,
                runToken: engine.runToken,
                finishAuthorized: engine.finishAuthorized
            };
            const rollbackEngineState = () => Object.assign(engine, previousEngineState);

            try {
                engine.activity = data.activity || activity;
                engine.content = data.content
                    ? JSON.parse(JSON.stringify(data.content))
                    : (typeof DictationProvider !== "undefined" && typeof DictationProvider.getContent === "function"
                        ? DictationProvider.getContent(engine.activity)
                        : null);

                if (!engine.content || !Array.isArray(engine.content.questions) || !engine.content.questions.length) {
                    rollbackEngineState();
                    return false;
                }

                if (!engine.restoreSession(data.state)) {
                    rollbackEngineState();
                    return false;
                }
            } catch (error) {
                rollbackEngineState();
                throw error;
            }


            if (typeof DictationScreen !== "undefined" && typeof DictationScreen.render === "function") {
                DictationScreen.render(engine.getState());
            }

            console.log("ActivitySessionManager: Dictation session restored", {
                activityId: activity.id,
                question: Number(engine.state.currentIndex || 0) + 1,
                totalQuestions: Number(engine.state.totalQuestions || 0)
            });
            return true;
        }

        if (data.kind === "wordPuzzle" && (engineName === "WordPuzzleEngine" || engineName === "wordPuzzle")) {
            if (typeof engine.restoreSession !== "function") return false;

            const previousEngineState = {
                activity: engine.activity,
                state: engine.state,
                round: engine.round
            };
            const rollbackEngineState = () => Object.assign(engine, previousEngineState);

            try {
                if (!engine.restoreSession(data, { emitReady: false })) {
                    rollbackEngineState();
                    return false;
                }
            } catch (error) {
                rollbackEngineState();
                throw error;
            }

            // The transaction coordinator publishes ActivityManager and ActivityState after
            // the session snapshot has been durably written and read back.
            return true;
        }

        if (data.kind === "quiz" && (engineName === "QuizEngine" || engineName === "quiz")) {
            if (typeof QuizScreen === "undefined" || typeof QuizScreen.show !== "function") return false;
            const app = typeof document !== "undefined" && document.getElementById("app");
            if (!app) return false;

            const previousEngineState = {
                activity: engine.activity,
                questions: engine.questions,
                currentQuestion: engine.currentQuestion,
                state: engine.state
            };
            const previousScore = typeof ScoreManager !== "undefined"
                ? { score: ScoreManager.score, correct: ScoreManager.correct, wrong: ScoreManager.wrong }
                : null;
            const previousScreenLock = QuizScreen.isLocked;
            const previousMarkup = app.innerHTML;
            const rollback = () => {
                Object.assign(engine, previousEngineState);
                if (previousScore) Object.assign(ScoreManager, previousScore);
                if (previousScreenLock !== undefined) QuizScreen.isLocked = previousScreenLock;
                app.innerHTML = previousMarkup;
            };

            try {
                engine.activity = data.activity || activity;
                engine.questions = Array.isArray(data.questions) ? JSON.parse(JSON.stringify(data.questions)) : [];
                engine.currentQuestion = Number(data.currentQuestion || 0);
                engine.state = { ...(data.state || {}), started: true, isFinished: false };

                const question = typeof engine.getQuestion === "function" ? engine.getQuestion() : null;
                if (!question) {
                    rollback();
                    return false;
                }

                if (typeof ScoreManager !== "undefined") {
                    ScoreManager.score = Number(data.score || 0);
                    ScoreManager.correct = Number(data.correct || 0);
                    ScoreManager.wrong = Number(data.wrong || 0);
                }

                QuizScreen.reset();
                QuizScreen.show({
                    title: activity.title,
                    score: typeof ScoreManager !== "undefined" ? ScoreManager.score : Number(data.score || 0),
                    currentQuestion: engine.currentQuestion + 1,
                    totalQuestions: engine.questions.length,
                    question
                });
            } catch (error) {
                rollback();
                throw error;
            }

            return true;
        }

        if (data.kind === "memory" && (engineName === "MemoryEngine" || engineName === "memory")) {
            if (
                typeof MemoryScreen === "undefined" ||
                typeof MemoryScreen.show !== "function" ||
                typeof document === "undefined"
            ) return false;
            const app = document.getElementById("app");
            if (!app || !Array.isArray(data.cards) || data.cards.length === 0) return false;

            const engineFields = [
                "activity", "cards", "firstCard", "secondCard", "lockBoard",
                "matchedPairs", "moves", "totalPairs", "finished",
                "finishTimer", "finishPending", "finishDueAt",
                "mismatchTimer", "mismatchPending", "mismatchDueAt"
            ];
            const previousEngineState = {};
            engineFields.forEach(key => { previousEngineState[key] = engine[key]; });
            const previousScore = typeof ScoreManager !== "undefined"
                ? { score: ScoreManager.score, correct: ScoreManager.correct, wrong: ScoreManager.wrong }
                : null;
            const previousMarkup = app.innerHTML;
            const rollback = () => {
                if (engine.finishTimer !== null && engine.finishTimer !== undefined) clearTimeout(engine.finishTimer);
                if (engine.mismatchTimer !== null && engine.mismatchTimer !== undefined) clearTimeout(engine.mismatchTimer);
                Object.assign(engine, previousEngineState);
                if (previousEngineState.finishPending && typeof engine.scheduleFinish === "function") {
                    engine.finishTimer = null;
                    engine.scheduleFinish();
                }
                if (previousEngineState.mismatchPending && typeof engine.scheduleMismatch === "function") {
                    engine.mismatchTimer = null;
                    engine.scheduleMismatch();
                }
                if (previousScore) Object.assign(ScoreManager, previousScore);
                app.innerHTML = previousMarkup;
            };

            try {
                if (engine.finishTimer !== null && engine.finishTimer !== undefined) clearTimeout(engine.finishTimer);
                if (engine.mismatchTimer !== null && engine.mismatchTimer !== undefined) clearTimeout(engine.mismatchTimer);
                engine.activity = data.activity || activity;
                engine.cards = JSON.parse(JSON.stringify(data.cards));
                engine.firstCard = null;
                engine.secondCard = null;
                engine.lockBoard = false;
                engine.finishTimer = null;
                engine.finishPending = data.finishPending === true &&
                    Number(data.matchedPairs) === Number(data.totalPairs) &&
                    Number(data.totalPairs) > 0;
                engine.finishDueAt = engine.finishPending && Number.isFinite(Number(data.finishDueAt))
                    ? Number(data.finishDueAt) : null;
                engine.mismatchPending = data.mismatchPending === true &&
                    !engine.finishPending && data.lockBoard === true &&
                    data.firstCardId !== null && data.firstCardId !== undefined &&
                    data.secondCardId !== null && data.secondCardId !== undefined;
                engine.mismatchDueAt = engine.mismatchPending && Number.isFinite(Number(data.mismatchDueAt))
                    ? Number(data.mismatchDueAt) : null;

                // A stable one-card turn is resumable: reconnect the live card
                // reference from its serialized ID rather than persisting an object pointer.
                // Older snapshots without firstCardId are normalized so they cannot leave
                // an orphaned face-up card that the engine cannot recognize.
                const hasPendingFinish = engine.finishPending;
                const hasPendingMismatch = engine.mismatchPending;
                const hasPendingSecondCard = !hasPendingFinish && !hasPendingMismatch &&
                    (data.lockBoard === true || data.secondCardId !== null && data.secondCardId !== undefined);
                if (hasPendingFinish) {
                    engine.cards.forEach(card => {
                        if (!card.matched) throw new Error("Pending Memory finish contains an unmatched card");
                    });
                    engine.lockBoard = true;
                } else if (hasPendingMismatch) {
                    engine.firstCard = engine.cards.find(card => String(card.id) === String(data.firstCardId)) || null;
                    engine.secondCard = engine.cards.find(card => String(card.id) === String(data.secondCardId)) || null;
                    if (!engine.firstCard || !engine.secondCard ||
                        engine.firstCard === engine.secondCard ||
                        engine.firstCard.matched || engine.secondCard.matched ||
                        !engine.firstCard.flipped || !engine.secondCard.flipped) {
                        rollback();
                        return false;
                    }
                    engine.lockBoard = true;
                } else if (hasPendingSecondCard) {
                    engine.cards.forEach(card => {
                        if (card.flipped && !card.matched) card.flipped = false;
                    });
                } else if (data.firstCardId !== null && data.firstCardId !== undefined) {
                    engine.firstCard = engine.cards.find(card => String(card.id) === String(data.firstCardId)) || null;
                    if (!engine.firstCard || !engine.firstCard.flipped || engine.firstCard.matched) {
                        rollback();
                        return false;
                    }
                } else {
                    engine.cards.forEach(card => {
                        if (card.flipped && !card.matched) card.flipped = false;
                    });
                }

                engine.matchedPairs = Number(data.matchedPairs || 0);
                engine.moves = Number(data.moves || 0);
                engine.totalPairs = Number(data.totalPairs || 0);
                engine.finished = data.finished === true && !engine.finishPending;
                if (engine.finishPending) engine.lockBoard = true;

                if (typeof ScoreManager !== "undefined") {
                    ScoreManager.score = Number(data.score || 0);
                    ScoreManager.correct = Number(data.correct || 0);
                    ScoreManager.wrong = Number(data.wrong || 0);
                }

                const rendered = MemoryScreen.show({
                    title: activity.title || "بازی حافظه",
                    cards: engine.cards
                });
                if (rendered !== true) {
                    rollback();
                    return false;
                }
            } catch (error) {
                rollback();
                throw error;
            }

            return true;
        }

        if (data.kind === "puzzle" && (engineName === "PuzzleEngine" || engineName === "puzzle")) {
            if (
                !data.state || typeof data.state !== "object" || Array.isArray(data.state) ||
                !data.puzzle || typeof data.puzzle !== "object" || Array.isArray(data.puzzle) ||
                !Array.isArray(data.items) || !Number.isFinite(Number(data.moves)) ||
                typeof document === "undefined" ||
                typeof PuzzleScreen === "undefined" || typeof PuzzleScreen.show !== "function"
            ) return false;
            const app = document.getElementById("app");
            if (!app) return false;

            const engineFields = [
                "activity", "state", "puzzle", "questions", "currentQuestion", "items",
                "userAnswer", "moves", "transitioning", "checking", "finishAcceptedThisCheck",
                "startRequestId", "transitionRequestId"
            ];
            const previousEngineState = {};
            engineFields.forEach(key => { previousEngineState[key] = engine[key]; });
            const previousScore = typeof ScoreManager !== "undefined"
                ? { score: ScoreManager.score, correct: ScoreManager.correct, wrong: ScoreManager.wrong }
                : null;
            const previousMarkup = app.innerHTML;
            const previousJigsawStates = {
                facade: typeof JigsawPuzzle !== "undefined" ? JigsawPuzzle.state : undefined,
                image: typeof JigsawImagePuzzle !== "undefined" ? JigsawImagePuzzle.state : undefined,
                words: typeof JigsawWordPuzzle !== "undefined" ? JigsawWordPuzzle.state : undefined
            };
            const isJigsaw = data.puzzle.type === "jigsaw";
            const rollback = () => {
                // Restore the visible UI even if a core-state rollback itself throws.
                try {
                    Object.assign(engine, previousEngineState);
                    if (previousScore) Object.assign(ScoreManager, previousScore);
                    if (typeof JigsawPuzzle !== "undefined") JigsawPuzzle.state = previousJigsawStates.facade;
                    if (typeof JigsawImagePuzzle !== "undefined") JigsawImagePuzzle.state = previousJigsawStates.image;
                    if (typeof JigsawWordPuzzle !== "undefined") JigsawWordPuzzle.state = previousJigsawStates.words;
                } finally {
                    app.innerHTML = previousMarkup;
                }
            };

            try {
                engine.activity = data.activity || activity;
                engine.state = { ...data.state, started: true, isFinished: false };
                engine.puzzle = JSON.parse(JSON.stringify(data.puzzle));
                // Reconcile persisted Jigsaw state with the current activity definition.
                // Older sessions may contain the old nested { content: { image, rows, cols } }
                // shape, so the saved session must not override the current asset definition.
                if (isJigsaw && activity.puzzle) {
                    const currentPuzzle = activity.puzzle;
                    const currentContent = currentPuzzle.content || {};
                    const currentImage = currentPuzzle.image || currentContent.image;
                    const currentRows = currentPuzzle.rows || currentContent.rows;
                    const currentCols = currentPuzzle.cols || currentContent.cols;
                    if (currentImage) engine.puzzle.image = currentImage;
                    if (currentRows) engine.puzzle.rows = currentRows;
                    if (currentCols) engine.puzzle.cols = currentCols;
                }
                engine.items = JSON.parse(JSON.stringify(data.items));
                engine.userAnswer = data.userAnswer;
                engine.moves = Number(data.moves);

                if (isJigsaw) {
                    if (
                        typeof JigsawPuzzle === "undefined" ||
                        typeof JigsawPuzzle.restoreFromEngine !== "function" ||
                        JigsawPuzzle.restoreFromEngine() !== true
                    ) {
                        rollback();
                        return false;
                    }
                }

                const rendered = PuzzleScreen.show(engine.getState());
                if (rendered === false || !app.innerHTML ||
                    !app.innerHTML.includes("puzzleScreen") ||
                    (isJigsaw && !app.innerHTML.includes("jigsawScreen"))) {
                    rollback();
                    return false;
                }
            } catch (error) {
                rollback();
                throw error;
            }

            // Activity publication is deferred until the durable resume commit.
            return true;
        }

        if (engineName === "classification" || engineName === "ClassificationEngine") {
            if (typeof engine.restoreSession !== "function") return false;
            if (!Array.isArray(data.items) || !Array.isArray(data.categories)) return false;
            if (data.items.length === 0 || data.categories.length === 0) return false;

            const fullActivity =
                typeof ActivityManager !== "undefined" && typeof ActivityManager.loadActivityConfig === "function"
                    ? await ActivityManager.loadActivityConfig(activity)
                    : activity;

            if (!fullActivity || !fullActivity.classification) return false;

            // ClassificationEngine.restoreSession() requires activityData
            // before it can rebuild its content. Preserve its previous engine
            // fields if validation rejects the snapshot or restoration throws.
            const previousEngineState = {
                activityData: engine.activityData,
                content: engine.content,
                handler: engine.handler,
                state: engine.state
            };
            engine.activityData = fullActivity;
            let classificationRestored = false;
            try {
                classificationRestored = engine.restoreSession(data) === true;
            } catch (error) {
                Object.assign(engine, previousEngineState);
                throw error;
            }
            if (!classificationRestored) {
                Object.assign(engine, previousEngineState);
                return false;
            }

            // Do not call ClassificationEngine.start() on this path.
            // Platform activity publication is deferred until resume() verifies persistence.
            if (typeof ClassificationScreen !== "undefined" && typeof ClassificationScreen.show === "function") {
                ClassificationScreen.currentActivity = fullActivity;
                ClassificationScreen.currentState = engine.getState();
                ClassificationScreen.lastMessage = "";
                ClassificationScreen.show(engine.getState());
            }

            return true;
        }

        return false;
    },

    complete() {
        this.clear();
        this.gameplayActive = false;
        document.body.classList.remove("activity-playing");
        document.body.classList.remove("activity-result-open");
        this.hideOverlay();
        this.removeExitControl();
    },

    installExitControl() {
        this.removeExitControl();
        if (!this.gameplayActive) return;

        const button = document.createElement("button");
        button.id = this.exitControlId;
        button.type = "button";
        button.textContent = "☰";
        button.title = "مکث و خروج";
        button.setAttribute("aria-label", "مکث و خروج از فعالیت");
        button.onclick = () => this.showOverlay();
        document.body.appendChild(button);
    },

    removeExitControl() {
        const button = document.getElementById(this.exitControlId);
        if (button) button.remove();
    },

    showOverlay() {
        const saved = this.capture("resumable");
        this.hideOverlay();

        const overlay = document.createElement("div");
        overlay.id = this.overlayId;
        overlay.dir = "rtl";

        const box = document.createElement("div");
        box.className = "activityRuntimeModal";
        box.innerHTML = '<h2>فعالیت متوقف شد</h2><p>' + (saved ? 'وضعیت فعلی ذخیره شد.' : 'ذخیره خودکار این بازی در دسترس نیست؛ می‌توانید به فعالیت‌ها برگردید.') + '</p><div class="activityRuntimeActions"><button id="activitySessionResumeBtn" type="button">ادامه فعالیت</button><button id="activitySessionExitBtn" type="button">' + (saved ? 'خروج و ذخیره' : 'خروج') + '</button></div>';

        overlay.appendChild(box);
        document.body.appendChild(overlay);

        const resumeButton = document.getElementById("activitySessionResumeBtn");
        const exitButton = document.getElementById("activitySessionExitBtn");

        if (resumeButton) resumeButton.onclick = () => this.hideOverlay();
        if (exitButton) exitButton.onclick = () => this.exit();
    },

    hideOverlay() {
        const overlay = document.getElementById(this.overlayId);
        if (overlay) overlay.remove();
    },

    connect() {
        if (this.initialized) return;
        this.initialized = true;

        EventManager.on("activityReady", payload => {
            if (!payload || !payload.activity) return;

            // A restore path does not need a new session. More importantly,
            // never replace a restored session with a fresh one on lifecycle
            // events.
            if (this.restoringSession) {
                console.log("ActivitySessionManager: activityReady ignored during session restore");
                return;
            }

            this.begin(payload.activity);
            this.gameplayActive = true;
            document.body.classList.add("activity-playing");
            this.installExitControl();
        });

        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden" && this.gameplayActive) {
                this.capture("resumable");
            }
        });

        window.addEventListener("beforeunload", () => {
            if (this.gameplayActive) this.capture("resumable");
        });

        console.log("Activity Session Manager v1.9 Ready");
    }
};

window.ActivitySessionManager = ActivitySessionManager;
ActivitySessionManager.connect();