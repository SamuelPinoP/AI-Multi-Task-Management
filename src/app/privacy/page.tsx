import type { Metadata } from "next";
import Link from "next/link";
import { ContactLink, LegalDocument, legalLinkClass, legalListClass, LegalSection } from "@/components/legal";
import { LEGAL_LINK_PREFETCH, MINIMUM_AGE, TERMS_PATH } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Privacy Policy · AI Multi",
  description: "What AI Multi collects, why, who processes it, and the choices you have.",
};

/**
 * The Privacy Policy (#358), linked from the home page, the log in and sign up
 * pages, the Account page, and Google's sign-in screen (#356). Keep it true to
 * the code: update it, and LEGAL_LAST_UPDATED, whenever what the app collects
 * or who processes it changes.
 */
export default function PrivacyPage() {
  return (
    <LegalDocument
      title="Privacy Policy"
      intro={
        <>
          <p>
            AI Multi is a free app for notes, tasks, events, projects and team chat. Samuel Pino runs it as a personal,
            non-commercial project. This policy explains what AI Multi collects, why, who helps process it, and the choices
            you have. Questions are welcome at <ContactLink />.
          </p>
        </>
      }
    >
      <LegalSection id="summary" title="The short version">
        <ul className={legalListClass}>
          <li>AI Multi collects what it needs to work: your account details and what you create in it.</li>
          <li>It doesn&apos;t sell your data, show ads, or use advertising trackers.</li>
          <li>It counts visits anonymously, with no cookies and no IP addresses.</li>
          <li>It records when and how you sign in, and when you last used it, but never your IP address.</li>
          <li>With Sign in with Google, it receives only your Google account&apos;s ID, name and email address.</li>
          <li>
            If you ask the AI assistant something, your question and what it looks up to answer go to Google&apos;s Gemini
            API, only after you agree to that. So does a task you ask it to estimate; once a task has an estimate, its
            subtasks get one automatically. AI Multi keeps your last 20 chats with it until you delete them.
          </li>
          <li>
            If you speak instead of typing, in a note, in a new task or to the assistant, your browser turns what you say
            into text, and AI Multi never gets the sound. A voice note is different: it&apos;s a recording, kept with the
            note.
          </li>
          <li>
            If you connect an AI app such as Claude or ChatGPT, it can read your work when you ask it to, and change it if
            you allow that, and the company that runs it processes what it reads. You can disconnect it at any time.
          </li>
          <li>
            If you connect AI Multi for Android, it keeps a copy of your projects, labels, tasks, notes and events on
            your phone, with the files attached to them, the names of the people in your projects, the project chats you
            open there, and your own name and email address. It can show more of what you see in AI Multi, such as your
            goals and direct messages. If you let it make changes, it also changes your work and sends your messages. You
            can disconnect it at any time.
          </li>
          <li>
            If you connect a project to a GitHub repository, everyone in that project sees its open pull requests and
            issues, the pull requests that name the project&apos;s tasks, and which checks fail on its default branch. AI
            Multi keeps the repository&apos;s name, your GitHub username, what the tasks show of their pull requests, and
            the last failure of each check. If you choose, its issues become tasks in the project too, and a task you send
            there becomes an issue that everyone who can see the repository can read. You can disconnect it at any time.
          </li>
          <li>You can ask to see, export or delete your data at any time.</li>
          <li>AI Multi is for people {MINIMUM_AGE} and older.</li>
        </ul>
      </LegalSection>

      <LegalSection id="collect" title="What AI Multi collects">
        <p>
          <strong>Account details.</strong> Your name, username and email address, and your password, which is stored only
          as a salted scrypt hash that nobody can read back. AI Multi also records when you confirmed your email address.
          Someone who types your exact username can invite you to a project; they see your name, never your email, and
          nobody can browse or search everyone in AI Multi.
        </p>
        <p>
          <strong>Sign in with Google.</strong> If you choose Continue with Google, Google shares your Google account&apos;s
          ID, your name and your email address, and whether Google has confirmed that address (the <code>openid</code>,{" "}
          <code>email</code> and <code>profile</code> scopes). AI Multi never receives your Google password and can&apos;t
          see your Gmail, Drive, contacts or anything else in your Google account. See{" "}
          <a href="#google" className={legalLinkClass}>
            Google user data
          </a>{" "}
          below.
        </p>
        <p>
          <strong>What you create.</strong> Notes, tasks, events, goals, projects, boards, tree pages, project chat messages
          and comments, direct messages to people you share a project with (only the two of you see them), files you
          upload, and the email addresses of people you invite to a project.
        </p>
        <p>
          <strong>Files on notes and tasks.</strong> A file you attach to a note or a task is kept in the browsers of
          everyone who can see it, and on their phones if they connected AI Multi for Android, not on AI Multi&apos;s
          servers. To reach them it waits in cloud storage until each browser that is signed in and each of those phones
          has it, for 7 days at most. AI Multi keeps its name, type, size and SHA-256 fingerprint, a preview of a few
          kilobytes, and which of those browsers and phones have it. A recording on a note is one of these files: for it,
          AI Multi also keeps how long it is, when it was made, and whether its words are written.
        </p>
        <p>
          <strong>Speaking instead of typing.</strong> The microphone in a note, in a new task and in the assistant&apos;s
          message box works only after you allow it in your browser, and listens only from when you tap it until you stop
          or pause. Your browser, not AI Multi, turns what you say into text. To do that, most browsers send the sound to
          the company that makes them, under its own privacy terms: Chrome to Google, Edge to Microsoft and Safari to
          Apple. Some browsers and devices do it themselves, as Firefox does. The sound never reaches AI Multi&apos;s
          servers. The text does once it&apos;s saved with the note or the task, or once you send it to the assistant.
        </p>
        <p>
          <strong>Voice notes.</strong> Recording one here uses your microphone, once you allow it in your browser, from
          when the page says that it records until you stop or pause. The sound is kept as a file on the note, as above.
          AI Multi&apos;s servers never write the words. Where the page shows them while you speak, your browser does, the
          same way as when you speak instead of typing: most browsers send the sound to the company that makes them for
          that, under its own privacy terms. Where the page asks you to choose, Sound writes no words and Words keeps no
          sound.
        </p>
        <p>
          <strong>Words written on your device.</strong> Where the page says that the words are written when you stop, and
          when you choose Write the words under a recording, your own device writes them from the sound, which isn&apos;t
          sent anywhere for that. It does so with a speech model of about 80 MB, which your browser downloads once,
          after asking you, from Hugging Face, the company that hosts it. Hugging Face sees that AI Multi asks for the
          model, your IP address, and your browser&apos;s name, version and language. It never gets the sound or the words.
          The model stays in your browser until you clear AI Multi&apos;s data there, or your browser makes room.
        </p>
        <p>
          <strong>Signing in and preferences.</strong> A session cookie keeps you signed in; AI Multi stores only a SHA-256
          fingerprint of its secret. Other cookies and your browser&apos;s local storage remember your time zone, theme,
          accent color, text size, how you left the sidebar, chats and calendar, and whether this browser has signed in to
          an account before, so it opens the log-in page when guest workspaces are off. All of these are needed for the app
          to work the way you set it up. There are no advertising or analytics cookies. AI Multi also saves your time zone
          (such as &quot;Europe/Madrid&quot;) with your account, so AI apps you connect know which day it is for you.
        </p>
        <p>
          <strong>Trying it without an account.</strong> If you open AI Multi without an account, it makes a guest
          workspace with a few sample items. What you add stays in it, reachable only from this browser, until 30 days
          after your last visit. If you sign up from it, the guest workspace becomes your account.
        </p>
        <p>
          <strong>Sign-in history.</strong> Each time you sign in, AI Multi records when, how (with a password or Google, or
          by signing up), the kind of browser and device (such as &quot;Chrome on Windows&quot;), and the country your
          connection comes from, as the hosting provider reports it. It keeps neither your IP address nor the rest of what
          your browser sends. It also records when you last used the app, to the nearest hour.
        </p>
        <p>
          <strong>Visits.</strong> AI Multi counts page views with Vercel Web Analytics, which sets no cookies and keeps no
          IP addresses. Each view records the page&apos;s address (without anything after a &quot;?&quot; or &quot;#&quot;,
          and with ids replaced), the site you came from, your approximate location (country, region and city), and your
          browser, system and kind of device. Vercel tells visits apart by a fingerprint of the request that it discards
          after 24 hours, and AI Multi sees only totals, never who visited.
        </p>
        <p>
          <strong>The AI assistant.</strong> When you agree to its notice, AI Multi records when. It keeps your chats with
          the assistant, so you can come back to them: your questions, its answers, the links they showed to your items,
          and the changes it proposed, with which ones you applied. For each message you send it, and each estimate it makes, AI Multi also keeps a usage record: when, which model answered, how it
          went, how many requests and tokens it took, and the names of the lookups it made (such as &quot;open
          tasks&quot;), never what you asked or what it answered. See{" "}
          <a href="#ai" className={legalLinkClass}>
            The AI assistant
          </a>{" "}
          below.
        </p>
        <p>
          <strong>Connected AI apps.</strong> If you connect an AI app to your account, AI Multi keeps the connection and a
          record of each lookup the app makes, never what it asked or what it got. See{" "}
          <a href="#ai-apps" className={legalLinkClass}>
            Connected AI apps
          </a>{" "}
          below.
        </p>
        <p>
          <strong>AI Multi for Android.</strong> If you connect it, AI Multi keeps the connection. So that phones can
          catch up, it also records, whether or not you use the app, when an item is deleted for good, moved out of a
          project or given other labels, when a task loses its assignee or an item a file, when the people in a project
          change, and when a message in a project chat is sent, changed or deleted, never what the item or the message
          says. See{" "}
          <a href="#android" className={legalLinkClass}>
            AI Multi for Android
          </a>{" "}
          below.
        </p>
        <p>
          <strong>GitHub.</strong> If you connect a project to a GitHub repository, AI Multi keeps your GitHub username and
          the repository&apos;s name, and reads the repository&apos;s open pull requests and issues to show them in the
          project. With the project&apos;s tasks it keeps the pull requests that name them, the issues made from them,
          and the pull requests and issues someone links to them: their titles, states and authors&apos; GitHub
          usernames, among others. With the project it keeps the last failure of each check that failed on the
          repository&apos;s default branch. If its owner or an admin turns on Sync new issues, each new issue becomes a
          task, with the issue&apos;s description too, and so does each issue they import. See{" "}
          <a href="#github" className={legalLinkClass}>
            GitHub repositories
          </a>{" "}
          below.
        </p>
        <p>
          <strong>Feedback.</strong> If you use Send feedback, your message is emailed to Samuel with your name, username
          and email address, and whether he may email you about it. AI Multi doesn&apos;t store it; it stays in his email.
        </p>
        <p>
          <strong>Notifications.</strong> If you turn on browser notifications, AI Multi stores the push subscription your
          browser gives it. Your browser&apos;s push service (such as Google, Mozilla or Apple) uses it to deliver them.
        </p>
        <p>
          <strong>Security data.</strong> To limit sign-in attempts, sign-ups and emails, AI Multi counts requests by IP
          address and by account, keeping only SHA-256 fingerprints, never the addresses themselves. The hosting provider
          keeps short-lived request logs, which include IP addresses.
        </p>
      </LegalSection>

      <LegalSection id="use" title="How AI Multi uses it">
        <ul className={legalListClass}>
          <li>To run the app: sign you in, keep your work, and show it to you and to the people you share projects with.</li>
          <li>
            To send account emails: confirmation links, password resets, project invitations, and the reminders you set
            up. There are no marketing emails.
          </li>
          <li>To keep the app and its users safe: limits on attempts, abuse prevention, and confirming that email addresses are real.</li>
          <li>
            To understand how AI Multi is used, so it can get better: how many people visit (as anonymous totals), sign up,
            sign in and come back, and how many notes, tasks, events, projects and messages each account has, never what
            they say.
          </li>
          <li>
            To hear what you think: Samuel reads what you send with Send feedback, and may email you now and then,
            personally, to ask for your opinion of AI Multi. Answering is up to you, and if you&apos;d rather not be asked,
            say so and he won&apos;t ask again.
          </li>
          <li>To answer what you ask the AI assistant, and to estimate how long tasks will take, with Google&apos;s Gemini API.</li>
          <li>To let the AI apps you connect look up your work when you ask them to.</li>
          <li>
            To keep your work in step with AI Multi for Android on your phone, and to tell you there about new messages in
            your project chats, if you connect it.
          </li>
          <li>
            To show a project&apos;s members the pull requests and issues of its GitHub repository, to keep the
            project&apos;s tasks in step with them, to offer a task when a check fails there, and to open an issue there
            from a task that someone sends.
          </li>
          <li>To recover from problems: a daily backup of the database.</li>
        </ul>
        <p>
          AI Multi doesn&apos;t sell or rent your data, use it for advertising, or use it to train AI models. During the
          free beta, Google may use what the AI assistant sends it, as{" "}
          <a href="#ai" className={legalLinkClass}>
            The AI assistant
          </a>{" "}
          explains.
        </p>
      </LegalSection>

      <LegalSection id="google" title="Google user data">
        <p>
          When you use Sign in with Google, AI Multi uses your Google account&apos;s ID to recognize you on later sign-ins,
          your email address to create or find your AI Multi account (Google has confirmed it, so AI Multi treats it as
          confirmed), and your name as your display name. It stores these three and keeps no Google access tokens. It
          shares them with no one except the service providers below that run the app, and never uses them for advertising.
        </p>
        <p>
          AI Multi&apos;s use and transfer of information received from Google APIs adheres to the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" className={legalLinkClass}>
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
      </LegalSection>

      <LegalSection id="sharing" title="Who can see your data">
        <ul className={legalListClass}>
          <li>
            <strong>People you work with.</strong> Members of a project you share see your name, email address and what you
            add to that project, and the files you attach to its notes and tasks are copied to their browsers and phones.
            AI Multi deletes those copies when someone leaves the project, but not one they saved somewhere else. People
            you invite get an email with your name and the project&apos;s name.
          </li>
          <li>
            <strong>Your calendar link.</strong> If you make a calendar subscription link, anyone with that link can see your
            events and due tasks until you replace it or turn it off. A copy of that calendar is kept in storage for calendar
            apps to fetch, and is deleted when you replace the link or turn it off.
          </li>
          <li>
            <strong>People who can see a GitHub repository.</strong> If someone in a project sends one of its tasks to
            GitHub, everyone who can open the repository there can read what the task says, which is anyone when the
            repository is public.{" "}
            <a href="#github" className={legalLinkClass}>
              GitHub repositories
            </a>{" "}
            says what goes along.
          </li>
          <li>
            <strong>Samuel, who runs AI Multi.</strong> On a page only he can open, he sees each account&apos;s name,
            username and email address, its sign-in history, when it was last active, and how many items it has, never their
            content. Once a week he gets an email with how many people created an account, not who they are. He looks at
            anything else only to help you, to fix a problem, or when the law requires it.
          </li>
          <li>
            <strong>Service providers</strong> that process data for AI Multi, under their own privacy terms: Vercel hosts
            the app and counts visits (Web Analytics); Neon holds the database; Cloudflare R2 stores the files in project chats, those on notes and tasks while they wait for
            people&apos;s browsers and phones, the calendar copies behind calendar links, and database backups;
            Cloudflare Workers keeps a connection to your open pages so they show a teammate&apos;s changes within seconds,
            and those you make on your phone, passing on only which kind of thing changed and the IDs of the project and people
            concerned, never its content; Google sends email
            (Gmail), runs Sign in with Google, and answers the AI assistant&apos;s questions and makes its estimates
            (the Gemini API); GitHub supplies the details of the repositories that projects link or connect (AI Multi
            tells it only which one) and takes the tasks people send there; Hugging Face gives browsers the speech model that
            writes a recording&apos;s words on the device, and never gets the recording; and your browser&apos;s push service
            delivers the notifications you turned on, and Google&apos;s Firebase Cloud Messaging those that tell AI
            Multi for Android that something changed, which carry nothing else, or that a project chat has a new
            message, which carry only the project&apos;s ID.
          </li>
          <li>
            <strong>AI apps you connect</strong>, and the companies that run them, get what those apps look up, as{" "}
            <a href="#ai-apps" className={legalLinkClass}>
              Connected AI apps
            </a>{" "}
            explains.
          </li>
          <li>
            <strong>When the law requires it</strong>, or to protect people from harm.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="retention" title="How long data is kept">
        <ul className={legalListClass}>
          <li>Your account and what you create: until you delete them or ask for your account to be deleted.</li>
          <li>Items you delete wait in Trash until you empty it or delete them for good.</li>
          <li>
            Files on notes and tasks: in cloud storage until every browser and phone that needs them has them, 7 days at
            most. In a browser or on a phone: until the file or its note or task is deleted for good, you can no longer see
            it, or you remove it there. Logging out of a browser deletes the ones in it.
          </li>
          <li>Guest workspaces: deleted 30 days after their last use.</li>
          <li>Sign-in sessions: they end 30 days after their last use, and a year after signing in at the latest.</li>
          <li>Sign-in history: a year.</li>
          <li>Feedback you send: in Samuel&apos;s email until he deletes it.</li>
          <li>Visit counts: anonymous totals that Vercel keeps under its own terms; the fingerprint that tells visits apart, 24 hours.</li>
          <li>Email confirmation links: 24 hours. Password reset links: 1 hour.</li>
          <li>Notifications in the app: 90 days.</li>
          <li>
            Chats with the AI assistant: your last 20, until you delete them. Starting a 21st deletes the oldest, and a chat
            you haven&apos;t opened for 90 days is deleted.
          </li>
          <li>AI assistant usage records: 90 days.</li>
          <li>Connected AI apps: until you disconnect them. The record of their lookups: 30 days.</li>
          <li>
            AI Multi for Android: until you disconnect it, and the address that tells your phone something changed
            until then too. The records of what changed, which let phones catch up: 91 days. Backups leave out both.
          </li>
          <li>
            A project&apos;s GitHub repository, and the last failure of each of its checks: until someone disconnects or
            unlinks it, or deletes the project. The pull requests and issues on a task: until then too, or until they no
            longer belong to it, the task moves to another project or it&apos;s deleted for good. A task made from an issue
            or from a failing check stays, as long as any other task, and an issue made from a task stays on GitHub. Your
            GitHub username: until your account is deleted, or you ask for it to be removed.
          </li>
          <li>Database backups: the 30 most recent daily backups, so deleted data leaves the backups within 30 days.</li>
        </ul>
      </LegalSection>

      <LegalSection id="choices" title="Your choices and rights">
        <p>
          You can change your username on the Account page and delete what you create. To get a copy of your data, correct
          your details, or delete your account and everything in it, email <ContactLink /> from the address on your account.
          You&apos;ll get an answer within 30 days. Depending on where you live, you may have more rights, such as objecting
          to how your data is used or complaining to your data protection authority.
        </p>
      </LegalSection>

      <LegalSection id="security" title="Security">
        <p>
          Connections use HTTPS. Passwords are hashed with scrypt, and the secrets in sessions and emailed links are stored
          only as fingerprints. Uploaded files are stored privately and served only to people with access to them, and every
          request is checked against your role in the project. No system is perfectly secure, so please use a strong
          password you don&apos;t use anywhere else.
        </p>
      </LegalSection>

      <LegalSection id="age" title="Age">
        <p>
          AI Multi is for people {MINIMUM_AGE} and older, partly because its AI assistant uses a service that may not be
          offered to anyone younger. AI Multi doesn&apos;t knowingly collect data from anyone under{" "}
          {MINIMUM_AGE}. If you believe someone under {MINIMUM_AGE} has an account, email <ContactLink /> and it will be
          deleted.
        </p>
      </LegalSection>

      <LegalSection id="ai" title="The AI assistant">
        <p>
          The AI assistant answers questions about your work and estimates how long tasks will take. It runs on
          Google&apos;s Gemini API. Before your first question, the app tells you what it sends and asks you to agree;
          until you do, nothing is sent. After that, something is sent only when you ask something, when you click
          Estimate on a task, or when a task with an estimate has subtasks to estimate (see Estimates below).
        </p>
        <ul className={legalListClass}>
          <li>
            <strong>What is sent to Google:</strong> your question with the messages before it in that chat (up to 12 in
            all), and what the assistant looks up in your workspace to answer it. That can be task titles, numbers (such as
            AM-142), statuses, priorities and due dates; event titles, dates and times; the names of the projects these
            belong to and how far along each project is; note titles with a short excerpt; and your weekly goals. It sends
            only what the question needs, never your whole workspace, and never your email address or password. For an
            estimate, it sends only the task&apos;s title and description and the titles of its subtasks.
          </li>
          <li>
            <strong>Speaking instead of typing:</strong> your browser turns what you say into text, as{" "}
            <a href="#collect" className={legalLinkClass}>
              What AI Multi collects
            </a>{" "}
            says. The sound never reaches AI Multi&apos;s servers, and neither does the text until you send it.
          </li>
          <li>
            <strong>Estimates:</strong> on a task without an estimate, Estimate asks how long it will take and adds the
            answer as the task&apos;s Estimate section, marked AI estimate, which you can edit or remove like any section.
            Its subtasks without an estimate get one in the same request. After that, its subtasks follow it: a subtask
            added later gets its own estimate automatically, and when a task gets an estimate after its subtasks exist,
            those without one get theirs. Each request is made for the person who added the subtask or the estimate, and
            only if they have agreed to the assistant&apos;s notice.
          </li>
          <li>
            <strong>How Google may use it:</strong> during the free beta, AI Multi uses the Gemini API&apos;s free tier.
            Under the{" "}
            <a href="https://ai.google.dev/gemini-api/terms" className={legalLinkClass}>
              Gemini API Additional Terms of Service
            </a>
            , Google may use what is sent to improve its products, and people at Google may read it. So don&apos;t include
            passwords, health or money details, or anything confidential, in your questions or in what you ask about.
          </li>
          <li>
            <strong>In the European Economic Area, Switzerland and the United Kingdom,</strong> Google&apos;s free tier may
            not be used, so nothing is sent to Google: your planner answers instead, and tasks get no AI estimates.
          </li>
          <li>
            <strong>What AI Multi keeps:</strong> when you agreed to the notice; your last 20 chats, each with your
            questions, the answers, the links they showed, and the changes the assistant proposed, with which ones you
            applied; and a usage record of each message and estimate for 90 days, without its
            content. Starting a 21st chat deletes the oldest, and a chat you haven&apos;t opened for 90 days is deleted.
          </li>
          <li>
            <strong>Deleting your chats:</strong> delete a chat from its ⋯ menu, or every chat with Delete all chats under
            the list on the AI page. They&apos;re deleted for good, and leave the backups within 30 days.
          </li>
          <li>
            <strong>Limits:</strong> each account may send a set number of requests a day, and each estimate is one; after
            that, your planner answers and no estimates are made until the next day.
          </li>
        </ul>
        <p>
          Answers can be wrong; check them before you rely on them. The assistant can propose changes to your tasks,
          projects, notes and calendar, such as a new task, a new note, a new date, or moving a task to the Trash, but it
          can&apos;t make them.
          Nothing changes until you tick the ones you want and apply them yourself, as you; you can cancel instead, and
          what you leave expires after an hour. Changes you apply show in Activity as made via AI Multi. Estimates are the
          exception: they go straight into the task&apos;s Estimate section, as you, and show in its Activity the same way.
        </p>
      </LegalSection>

      <LegalSection id="ai-apps" title="Connected AI apps">
        <p>
          You can connect an AI app that supports MCP, such as Claude, ChatGPT or Cursor, to your AI Multi account, so it
          can look up your work, and change it if you allow that, when you ask it to. An app connects only after you approve
          it on an AI Multi page that names it. Guest workspaces and accounts whose email address isn&apos;t confirmed can&apos;t connect one.
        </p>
        <ul className={legalListClass}>
          <li>
            <strong>What a connected app can see:</strong> what it looks up to answer you, from the tasks, events, projects,
            notes and weekly goals you can see in AI Multi, including those in projects you share with other people. That
            can be task titles, numbers (such as AM-142), descriptions, statuses, priorities, due dates and labels, and the
            tasks, notes and goals they&apos;re linked to; event titles, dates and times; project names and how far along
            each project is; note titles with a short excerpt; your weekly goals; and counts of your tasks. When it
            changes something, it also gets back what changed, and the names of a shared project&apos;s members or labels it
            asked for. It never sees your password or anyone&apos;s email address.
          </li>
          <li>
            <strong>Who processes it:</strong> what an app reads goes to the company that runs it, such as Anthropic, OpenAI
            or Google, and from then on that company&apos;s terms and privacy policy apply, not this one. Connect only apps
            you trust, and check their terms before you do.
          </li>
          <li>
            <strong>What it can do:</strong> what you allow on that page: see your work, and, if you leave the box ticked,
            create and change tasks, events, notes and projects, comment on tasks, and move tasks, events and notes to the
            Trash, where you can restore them. It can&apos;t delete anything for good, and it can only change what you could
            change yourself. Its changes are made as you, and Activity and a task&apos;s history name the app, such as
            &quot;via Claude&quot;.
          </li>
          <li>
            <strong>What AI Multi keeps:</strong> each connection, with the app&apos;s name, the address the page showed,
            what you allowed it, when you connected it and when it was last used, to the nearest hour; a sign-in for each
            device the app is connected on, stored only as a hash, which ends after 30 days without use and a year after
            connecting at the latest; for 30 days, a record of each lookup or change: which app, which tool (such as
            &quot;open tasks&quot; or &quot;create tasks&quot;), whether it worked, how long it took and when, never what the
            app asked or what it got; and, with a task an app made from a web page such as a pull request, that page&apos;s
            address, so the same page doesn&apos;t get a second task. A connection is deleted 30 days after you disconnect
            it; the changes an app made stay, like your own.
          </li>
          <li>
            <strong>Disconnecting:</strong> on the Integrations page, under Connected apps, click Disconnect next to the
            app. It loses access at once. Deleting your account disconnects every app.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="android" title="AI Multi for Android">
        <p>
          AI Multi for Android can keep a copy of your work on your phone, in step with AI Multi. You connect it from
          the app&apos;s Settings, and it connects only after you approve it on the same AI Multi page as AI apps.
          Guest workspaces and accounts whose email address isn&apos;t confirmed can&apos;t connect it.
        </p>
        <ul className={legalListClass}>
          <li>
            <strong>What it keeps on your phone:</strong> your projects, labels, tasks and subtasks, notes and events,
            including those in projects you share with other people and those in the Trash, the files attached to tasks and
            notes (with a version of the app that keeps files), the names of the people in those projects, and whom each
            task is assigned to. With a version of the app that has chats, also the project chats you open there: their
            messages, who wrote them, and the files you open. It also keeps your own name and email address, to show who is
            signed in. It never gets your password.
          </li>
          <li>
            <strong>What else it can show:</strong> what you open there that isn&apos;t in that copy, such as a task&apos;s
            comments and history, your goals, tree pages, notifications and direct messages, and a project&apos;s people,
            invitations and GitHub repository. It gets what AI Multi&apos;s own pages get, which can include the email
            address of someone you share a project with or invited to one.
          </li>
          <li>
            <strong>What it can do:</strong> keep that copy, and, if you allow it on that page, create, change and delete
            projects, labels, tasks, notes and events from your phone, attach files to tasks and notes, send messages and
            files in project chats, and edit and delete your own messages. It can then also do what you can on AI
            Multi&apos;s own pages with comments, estimates, goals, tree pages, notifications, direct messages, the Trash and
            your calendar link, and with a project&apos;s sections, people, invitations and GitHub repository, send feedback,
            and log you out of your browsers. It can&apos;t change your password or how you sign in, or connect other apps.
            Tasks, notes and events it deletes go to the Trash; projects, labels, files and messages are deleted for good, as
            they are in AI Multi. Its changes are made as you, and a task&apos;s history names the app (&quot;via AI Multi for
            Android&quot;). Opening a chat on your phone marks it as read in AI Multi too.
          </li>
          <li>
            <strong>What AI Multi keeps:</strong> the connection and your phone&apos;s sign-in, the same way as for AI apps
            above, and which attached files your phone has, until you disconnect it. So that phones can catch up, it also
            records, whether or not you use the app, when an item is deleted for good, moved out of a project or given other
            labels, when a task loses its assignee or an item a file, when the people in a project change, and when a message
            in a project chat is sent, changed or deleted: the kind of item, its ID, the IDs of the person and the project
            concerned, and the time, never what the item or the message says. These
            records are deleted after 91 days, and backups leave them out.
          </li>
          <li>
            <strong>Telling your phone:</strong> when something you can see changes, AI Multi can tell your phone, so it
            catches up without waiting for you to open the app, and when someone else writes in one of your project chats,
            so it can show a notification. For that it keeps the address that Google&apos;s Firebase Cloud Messaging gives
            the app on your phone, and sends Firebase a message for that address. It says only that something changed, never
            what, or that a project chat has a new message, with the project&apos;s ID and never the message or who wrote
            it. AI Multi forgets the address when you disconnect the app, when Firebase says it no longer works, or when the
            same phone connects to another account, and backups leave it out.
          </li>
          <li>
            <strong>Disconnecting:</strong> on the Integrations page, under Connected apps, click Disconnect next to AI
            Multi for Android. It loses access at once, and your phone signs out the next time it syncs. Deleting your
            account disconnects it too.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="github" title="GitHub repositories">
        <p>
          A project can show the open pull requests and issues of a GitHub repository. Its owner can link a public one by its
          address. Its owner and admins can also connect one, private or public, through AI Multi&apos;s app on GitHub, which
          they install there on the repositories they choose. A connected repository&apos;s pull requests also show on the
          project&apos;s tasks they name, and can change the status of those tasks. Its owner and admins can also turn on Sync
          new issues, which is off at first: each issue opened from then on becomes a task in the project, and the task keeps
          following it. With Import issues, they can make tasks of the ones that are there already. Everyone who can
          edit one of the project&apos;s tasks can send it to the connected repository as a new issue. When one of the
          repository&apos;s checks, which GitHub calls workflows, fails on its default branch, everyone in the project can
          make a task of it or dismiss it. Guest workspaces can&apos;t connect one.
        </p>
        <ul className={legalListClass}>
          <li>
            <strong>What AI Multi reads when you connect:</strong> your GitHub username, and the names of the repositories
            that both you and the app can open, with whether each is private, so you can choose one. GitHub asks you to
            confirm your account the first time, and gives AI Multi a token for it each time you connect. AI Multi uses it only
            for this and never stores it, and it stops working after 8 hours at most. AI Multi never sees your GitHub password.
          </li>
          <li>
            <strong>What it reads after that:</strong> when someone opens the project&apos;s page, the repository&apos;s
            name, description and counts, and its latest open pull requests and issues: their numbers, titles and states,
            when they last changed, and the GitHub usernames of the people who opened them. When someone opens a page that
            shows the project&apos;s tasks, comes back to one or clicks Sync now, at most every 2 minutes, it also reads the
            pull requests that changed since the last time, and looks for the tasks they name in their titles, descriptions
            and branch names. If a task is linked to an issue, or Sync new issues is on, it reads the issues that changed
            too, with their descriptions, their labels and the GitHub usernames of the people they&apos;re assigned to. An
            import reads the same of all its open issues, its closed ones or both, as whoever starts it chooses. Each time
            it looks for changes, it also reads the last runs of the repository&apos;s workflows on its default branch: how
            and when they ended, the names of the workflow and the branch, and the commit&apos;s ID and message. When someone
            sends a task that has labels, it reads the names of the repository&apos;s labels. AI Multi doesn&apos;t read the
            repository&apos;s code.
          </li>
          <li>
            <strong>Who sees it:</strong> everyone in the project, including people who can&apos;t open the repository on
            GitHub. So connect a private repository only to a project whose members may see that.
          </li>
          <li>
            <strong>What it sends there:</strong> nothing by itself. When someone who can edit a task clicks Send to
            GitHub and confirms it, AI Multi opens an issue with the task&apos;s title and description, a link to the
            task, which opens only for people who can see the task in AI Multi, and those of its labels that the
            repository has too. The issue is assigned to the person who has the task if they connected GitHub and GitHub
            lets them have it. Everyone who can open the repository can read the issue, which is anyone when the
            repository is public. It shows that AI Multi opened it, not who sent the task. It stays on GitHub when the
            task is deleted.
          </li>
          <li>
            <strong>What AI Multi keeps:</strong> your GitHub username, with your account; the repository&apos;s name, the
            IDs of the repository and of the app&apos;s installation on GitHub, and when it last asked GitHub, with the project;
            and the list you choose from, until you choose one or for about a day, which backups leave out. With a task,
            it keeps the pull requests that name it, the issue made from it, and the pull requests and issues someone
            links to it: their number, address, title and state, when they last changed, and the GitHub username of the
            person who opened them. The task&apos;s history says which pull request changed its status, by number. A
            task made from an issue also has the issue&apos;s description and labels, and is assigned to the
            project&apos;s member whose GitHub username the issue is assigned to. With the project, it keeps the numbers
            of the issues that became tasks or were made from them, so that none becomes a task twice, and how far the
            last import got, with the numbers of the issues it couldn&apos;t bring in. It also keeps the name of the
            repository&apos;s default branch and, for each workflow that failed there, the last failure: the names of the
            workflow and the branch, the run&apos;s number and time, the commit&apos;s ID and the first line of its message,
            and whether someone made a task of it or dismissed it, so that no failure is offered twice. A task made from
            one says the same. AI Multi stores no other pull requests, issues, descriptions, branch names or runs: it reads
            them again each time. Those of a public repository linked by its address stay in a cache, so GitHub isn&apos;t
            asked too often.
          </li>
          <li>
            <strong>What the app may do on GitHub:</strong> GitHub shows its permissions before you install it: to read
            issues, pull requests and workflow runs, and to change issues. AI Multi reads issues, their labels, pull requests
            and workflow runs, and opens an issue only when someone sends a task. This policy will say so before it does
            more.
          </li>
          <li>
            <strong>Disconnecting:</strong> in the project&apos;s GitHub section, click Disconnect. AI Multi stops reading the
            repository, and deletes its name and its checks&apos; last failures from the project, and its pull requests and
            issues from the project&apos;s tasks. Tasks made from its issues or its failing checks, or sent there, stay in the
            project and no longer follow an issue, and the issues stay on GitHub. The app stays installed on GitHub until you
            uninstall it there, in your settings under Applications, which ends its access to every repository at once. You can
            take back the confirmation of your account there too, under Authorized GitHub Apps.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="location" title="Where data is processed">
        <p>AI Multi and its providers may process data in the United States and in other countries where they operate.</p>
      </LegalSection>

      <LegalSection id="changes" title="Changes to this policy">
        <p>
          When this policy changes, the date at the top changes too. For significant changes, you&apos;ll be told in the app
          or by email before they take effect. Using AI Multi is also subject to the{" "}
          <Link href={TERMS_PATH} prefetch={LEGAL_LINK_PREFETCH} className={legalLinkClass}>
            Terms of Service
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection id="contact" title="Contact">
        <p>
          Samuel Pino, <ContactLink />.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
