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
  <div id="guardianStatus" role="status" aria-live="polite"></div>
  <section id="guardianLogin">
    <p>برای مشاهده دانش‌آموزان متصل، ابتدا شماره همراه خود را تأیید کنید.</p>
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
    <section id="guardianStudentReport" hidden aria-live="polite"></section>
    <h3>درخواست اتصال به دانش‌آموز</h3>
    <p>شناسه پروفایل دانش‌آموز را وارد کنید. درخواست در برنامه دانش‌آموز نمایش داده می‌شود و فقط پس از تأیید او اتصال برقرار خواهد شد.</p>
    <label for="guardianStudentId">شناسه دانش‌آموز</label>
    <input id="guardianStudentId" type="text" inputmode="text" autocomplete="off" maxlength="128">
    <button id="guardianRequestLink" type="button">ارسال درخواست اتصال</button>
    <button id="guardianRefreshStudents" type="button">به‌روزرسانی فهرست</button>
    <button id="guardianLogout" type="button">خروج از حساب والد</button>
  </section>
  <button id="guardianBackHome" type="button">بازگشت به صفحه اصلی</button>
</section>`;

            const $ = id => document.getElementById(id);
            const status = message => { $("guardianStatus").textContent = message || ""; };
            const busy = (id, value) => { $(id).disabled = Boolean(value); };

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
                    reportButton.textContent = "مشاهده گزارش";
                    reportButton.addEventListener("click", () => showStudentReport(student));
                    item.append(name, grade, reportButton);
                    list.appendChild(item);
                });
            };

            const showStudentReport = async student => {
                const panel = $("guardianStudentReport");
                panel.hidden = false;
                panel.replaceChildren();
                const heading = document.createElement("h3");
                heading.textContent = "گزارش آموزشی " + String(student.fullName || "دانش‌آموز");
                panel.appendChild(heading);
                const statusLine = document.createElement("p");
                statusLine.textContent = "در حال دریافت گزارش…";
                panel.appendChild(statusLine);
                try {
                    const result = await TahouriGuardianClient.getStudentReport(student.studentId);
                    panel.replaceChildren(heading);
                    if (!result.available || !Array.isArray(result.reports) || !result.reports.length) {
                        const empty = document.createElement("p");
                        empty.textContent = "هنوز گزارشی از فعالیت‌های این دانش‌آموز به سرور همگام‌سازی نشده است.";
                        panel.appendChild(empty);
                        return;
                    }
                    const latest = result.reports[0];
                    const report = latest.report || {};
                    const stats = report.statistics || {};
                    const overall = stats.overall || {};
                    const streak = report.dailyLearning || {};
                    const meta = document.createElement("p");
                    meta.textContent = "آخرین همگام‌سازی: " + String(latest.createdAt || latest.snapshotDate || "نامشخص");
                    panel.appendChild(meta);
                    const summary = document.createElement("ul");
                    [
                        "تعداد فعالیت‌ها: " + Number(overall.totalActivities || 0),
                        "مجموع امتیاز: " + Number(overall.totalScore || 0),
                        "میانگین امتیاز: " + Number(overall.averageScore || 0),
                        "پاسخ درست: " + Number(overall.totalCorrect || 0),
                        "پاسخ نادرست: " + Number(overall.totalWrong || 0),
                        "روزهای استمرار فعلی: " + Number(streak.currentStreak || 0),
                        "بهترین استمرار: " + Number(streak.bestStreak || 0)
                    ].forEach(value => {
                        const li = document.createElement("li");
                        li.textContent = value;
                        summary.appendChild(li);
                    });
                    panel.appendChild(summary);
                    const addSection = (titleText, values, getText) => {
                        const sectionTitle = document.createElement("h4");
                        sectionTitle.textContent = titleText;
                        panel.appendChild(sectionTitle);
                        const list = document.createElement("ul");
                        const entries = Object.values(values || {});
                        if (!entries.length) {
                            const li = document.createElement("li");
                            li.textContent = "داده‌ای ثبت نشده است.";
                            list.appendChild(li);
                        } else {
                            entries.slice(0, 30).forEach(value => {
                                const li = document.createElement("li");
                                li.textContent = getText(value);
                                list.appendChild(li);
                            });
                        }
                        panel.appendChild(list);
                    };
                    addSection("عملکرد درس‌ها", stats.subjects, x =>
                        String(x.subjectId || "درس") + " — " + Number(x.totalActivities || 0) +
                        " فعالیت، میانگین " + Number(x.averageScore || 0));
                    addSection("عملکرد فصل‌ها", stats.chapters, x =>
                        String(x.chapterId || "فصل") + " — " + Number(x.totalActivities || 0) +
                        " فعالیت، میانگین " + Number(x.averageScore || 0));
                    const days = Object.entries(streak.days || {}).sort((a,b) => b[0].localeCompare(a[0])).slice(0,7);
                    const dayTitle = document.createElement("h4");
                    dayTitle.textContent = "فعالیت‌های هفت روز اخیر";
                    panel.appendChild(dayTitle);
                    const dayList = document.createElement("ul");
                    days.forEach(([date, day]) => {
                        const li = document.createElement("li");
                        li.textContent = date + " — " + Number(day.activityCount || 0) +
                            " فعالیت، امتیاز " + Number(day.totalScore || 0);
                        dayList.appendChild(li);
                    });
                    if (!days.length) {
                        const li = document.createElement("li");
                        li.textContent = "فعالیت روزانه‌ای ثبت نشده است.";
                        dayList.appendChild(li);
                    }
                    panel.appendChild(dayList);
                } catch (error) {
                    panel.replaceChildren(heading);
                    const message = document.createElement("p");
                    message.textContent = error.message;
                    panel.appendChild(message);
                }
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

            $("guardianRequestLink").onclick = async () => {
                const field = $("guardianStudentId");
                const studentId = field.value.trim();
                if (!studentId) { status("شناسه دانش‌آموز را وارد کنید."); return; }
                busy("guardianRequestLink", true);
                try {
                    const result = await TahouriGuardianClient.requestLink(studentId);
                    field.value = "";
                    status(result.message || "درخواست ثبت شد؛ پس از تأیید دانش‌آموز، نام او در فهرست نمایش داده می‌شود.");
                } catch (error) { status(error.message); }
                finally { busy("guardianRequestLink", false); }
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
