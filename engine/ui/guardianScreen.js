// =====================================
// Tahouri Guardian Portal Screen
// =====================================
(function () {
    "use strict";

    const GuardianScreen = {
        challengeId: null,
        testCode: null,

        show: function () {
            const app = document.getElementById("app");
            if (!app) return;
            app.innerHTML = `
<section class="screen guardian-screen" dir="rtl">
  <h1>👨‍👩‍👧‍👦 پنل والدین</h1>
  <p>برای مشاهده دانش‌آموزان متصل، ابتدا شماره همراه خود را تأیید کنید.</p>
  <div id="guardianStatus" role="status" aria-live="polite"></div>
  <section id="guardianLogin">
    <label for="guardianName">نام و نام خانوادگی</label>
    <input id="guardianName" type="text" maxlength="120" autocomplete="name">
    <label for="guardianMobile">شماره همراه</label>
    <input id="guardianMobile" type="tel" inputmode="tel" autocomplete="tel" placeholder="09xxxxxxxxx" maxlength="14">
    <button id="guardianRequestOtp" type="button">دریافت کد تأیید</button>
    <div id="guardianVerifyArea" hidden>
      <label for="guardianOtp">کد شش‌رقمی پیامک‌شده</label>
      <input id="guardianOtp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
      <button id="guardianVerifyOtp" type="button">تأیید و ورود</button>
    </div>
  </section>
  <section id="guardianAccount" hidden>
    <h2 id="guardianWelcome"></h2>
    <h3>دانش‌آموزان متصل</h3>
    <ul id="guardianStudents"></ul>
    <section id="guardianProgressReport" aria-live="polite" hidden></section>
    <label for="guardianInvitation">کد دعوت دانش‌آموز</label>
    <input id="guardianInvitation" type="text" autocomplete="off" maxlength="128">
    <button id="guardianAcceptInvitation" type="button">اتصال دانش‌آموز</button>
    <button id="guardianRefreshStudents" type="button">به‌روزرسانی فهرست</button>
    <button id="guardianLogout" type="button">خروج از حساب والد</button>
  </section>
  <button id="guardianBackHome" type="button">بازگشت به صفحه اصلی</button>
</section>`;

            const $ = id => document.getElementById(id);
            const status = message => { $("guardianStatus").textContent = message || ""; };
            const busy = (id, value) => { $(id).disabled = Boolean(value); };

            const renderProgress = async student => {
                const report = $("guardianProgressReport");
                report.replaceChildren();
                report.hidden = false;
                const heading = document.createElement("h3");
                heading.textContent = "گزارش آموزشی — " + String(student.fullName || "دانش‌آموز");
                report.appendChild(heading);
                try {
                    const snapshots = await TahouriGuardianClient.getStudentProgress(student.studentId);
                    if (!snapshots.length) {
                        const empty = document.createElement("p");
                        empty.textContent = "هنوز گزارشی از فعالیت‌های این دانش‌آموز به سرور همگام‌سازی نشده است.";
                        report.appendChild(empty);
                        return;
                    }
                    const latest = snapshots[0];
                    const payload = latest.payload || {};
                    const overall = payload.statistics?.overall || {};
                    const learning = payload.learning || {};
                    const summary = document.createElement("p");
                    summary.textContent =
                        "فعالیت‌ها: " + Number(overall.totalActivities || 0) +
                        " | امتیاز کل: " + Number(overall.totalScore || 0) +
                        " | میانگین: " + Number(overall.averageScore || 0) +
                        " | پاسخ درست: " + Number(overall.totalCorrect || 0) +
                        " | پاسخ نادرست: " + Number(overall.totalWrong || 0);
                    report.appendChild(summary);
                    const streak = document.createElement("p");
                    streak.textContent = "استمرار فعلی: " + Number(learning.currentStreak || 0) +
                        " روز | بهترین استمرار: " + Number(learning.bestStreak || 0) + " روز";
                    report.appendChild(streak);
                    const synced = document.createElement("p");
                    synced.textContent = "آخرین همگام‌سازی: " + String(latest.syncedAt || "نامشخص");
                    report.appendChild(synced);
                    const subjects = payload.statistics?.subjects || {};
                    const subjectList = document.createElement("ul");
                    Object.values(subjects).slice(0, 12).forEach(value => {
                        const item = document.createElement("li");
                        item.textContent = String(value.subjectId || "درس") +
                            " — فعالیت: " + Number(value.totalActivities || 0) +
                            "، میانگین امتیاز: " + Number(value.averageScore || 0);
                        subjectList.appendChild(item);
                    });
                    if (subjectList.childElementCount) {
                        const title = document.createElement("h4");
                        title.textContent = "عملکرد درس‌ها";
                        report.append(title, subjectList);
                    }
                } catch (error) {
                    const message = document.createElement("p");
                    message.textContent = error.message || "دریافت گزارش انجام نشد.";
                    report.appendChild(message);
                }
            };

            const renderStudents = async () => {
                const students = await TahouriGuardianClient.getStudents();
                const list = $("guardianStudents");
                list.replaceChildren();
                if (!students.length) {
                    const item = document.createElement("li");
                    item.textContent = "هنوز دانش‌آموزی به این حساب متصل نشده است.";
                    list.appendChild(item);
                    return;
                }
                students.forEach(student => {
                    const item = document.createElement("li");
                    const name = document.createElement("strong");
                    name.textContent = String(student.fullName || "دانش‌آموز");
                    const grade = document.createElement("span");
                    grade.textContent = student.gradeId ? " — پایه " + String(student.gradeId) : "";
                    const reportButton = document.createElement("button");
                    reportButton.type = "button";
                    reportButton.textContent = "مشاهده گزارش آموزشی";
                    reportButton.addEventListener("click", () => renderProgress(student));
                    item.append(name, grade, reportButton);
                    list.appendChild(item);
                });
            };

            const showAccount = async () => {
                const result = await TahouriGuardianClient.getSession();
                if (!result.authenticated) throw new Error("نشست والد معتبر نیست؛ دوباره وارد شوید.");
                $("guardianLogin").hidden = true;
                $("guardianAccount").hidden = false;
                $("guardianWelcome").textContent = "خوش آمدید، " + String(result.guardian?.fullName || "والد گرامی");
                await renderStudents();
                status("ورود با موفقیت انجام شد.");
            };

            $("guardianRequestOtp").onclick = async () => {
                busy("guardianRequestOtp", true);
                try {
                    const result = await TahouriGuardianClient.requestOtp($("guardianName").value, $("guardianMobile").value);
                    this.challengeId = result.challengeId;
                    $("guardianVerifyArea").hidden = false;
                    $("guardianOtp").value = "";
                    status("کد تأیید ارسال شد. تا دو دقیقه فرصت دارید.");
                    if (result.testCode) status("حالت آزمایشی فعال است؛ کد آزمایش: " + result.testCode);
                } catch (error) { status(error.message); }
                finally { busy("guardianRequestOtp", false); }
            };

            $("guardianVerifyOtp").onclick = async () => {
                busy("guardianVerifyOtp", true);
                try {
                    if (!this.challengeId) throw new Error("ابتدا کد تأیید را درخواست کنید.");
                    await TahouriGuardianClient.verifyOtp(this.challengeId, $("guardianOtp").value);
                    this.challengeId = null;
                    this.testCode = null;
                    $("guardianOtp").value = "";
                    await showAccount();
                } catch (error) { status(error.message); }
                finally { busy("guardianVerifyOtp", false); }
            };

            $("guardianAcceptInvitation").onclick = async () => {
                const field = $("guardianInvitation");
                const token = field.value.trim();
                if (!token) { status("کد دعوت را وارد کنید."); return; }
                busy("guardianAcceptInvitation", true);
                try {
                    await TahouriGuardianClient.acceptInvitation(token);
                    field.value = "";
                    status("دانش‌آموز با موفقیت متصل شد.");
                    await renderStudents();
                } catch (error) { status(error.message); field.value = ""; }
                finally { busy("guardianAcceptInvitation", false); }
            };

            $("guardianRefreshStudents").onclick = async () => {
                try { await renderStudents(); status("فهرست به‌روزرسانی شد."); }
                catch (error) { status(error.message); }
            };

            $("guardianLogout").onclick = async () => {
                let serverLogoutConfirmed = false;
                try {
                    await TahouriGuardianClient.logout();
                    serverLogoutConfirmed = true;
                } catch (error) {
                    status("ارتباط با سرویس برقرار نشد؛ لغو نشست در سرور تأیید نشد و ممکن است نشست تا زمان انقضا معتبر بماند.");
                }
                $("guardianAccount").hidden = true;
                $("guardianLogin").hidden = false;
                $("guardianVerifyArea").hidden = true;
                this.challengeId = null;
                if (serverLogoutConfirmed) status("از حساب والد خارج شدید.");
                else status("از این دستگاه خارج شدید؛ لغو نشست در سرور تأیید نشد.");
            };

            $("guardianBackHome").onclick = () => {
                if (typeof Screen !== "undefined" && Screen.showHome) Screen.showHome();
            };
        }
    };

    window.GuardianScreen = GuardianScreen;
})();
