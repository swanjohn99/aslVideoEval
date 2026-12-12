# ClipResponse — Legal matters and counsel review

**Status:** Draft for attorney review; not approved legal terms or a statement of compliance.  
**Date:** 2026-12-12  
**Scope:** US higher education initially; applicability to other jurisdictions, schools and minors requires separate review.

This document records proposed product behavior, legal questions, draft notices and safeguards. It is suitable for a public repository; confidential legal advice, actual contracts, personal information, incident details and attorney communications must be maintained separately. Publication here does not create attorney-client privilege. No feature implementation or change to the current canonical business rules is authorized by this document.

## 1. Product and proposed export model

ClipResponse is a video-based learning platform, initially for ASL, with teacher-authored lessons, assignments, student video/text responses, quizzes, timestamped comments and evaluations. The intended business model is student-paid class access and free teacher access. Its browser-first design caches authorized media locally for offline learning; cloud media is subject to retention policies.

The proposed **Export your work** feature creates a student-owned, read-only, point-in-time class archive:

- By default, include the class structure available to that student, their own accepted submissions and appropriate returned personal feedback and results, subject to lawful disclosure and third-party rights. Do not treat student work as belonging to ClipResponse.
- A teacher-controlled class setting, **Allow students to save instructional content**, defaults OFF and permits inclusion of authorized teacher instructional videos, text and attachments in addition to student work. Consider using the same permission for explicit instructional-content download buttons. Teacher private notes, answer keys, unpublished content and other students' private material are never included merely because this setting is enabled.
- Obtain current server-side authorization for the export and each included content usage at acquisition. A previously cached copy is not independent authority to export. A revoked or expired enrollment cannot initiate a new instructional-content export. Define how an eligible former student obtains their own records independently of class access.
- Previously completed, legitimately authorized archives remain readable after class removal, enrollment expiry, permission changes, class deletion, media expiration or later edits. There is no periodic live-class authorization check or ordinary remote revocation of such archives. This is retention of a copy, not ongoing access to a service or permission to acquire later content.
- Import/view requires the original student's authenticated ClipResponse account; bind to an immutable account identity rather than email. Allow appropriate offline sessions without a fresh class check. No re-upload or live synchronization of archive contents. Decide account recovery, deletion, offline-session expiration and service discontinuation before launch.
- Ordinary playback caches are not permanent archives. The existing [business rules](business-rules.md) require ordinary cached class material to be reauthorized on reconnect. A future approved export feature must establish a narrow, explicit exception for completed authorized archives without weakening live access rules.

Counsel should confirm that this model is permissible under the relevant licenses and institutional contracts, including when retention cannot be reversed. Do not promise that the platform can ignore legal orders, infringement claims or privacy remedies. Determine how prospective blocking, user notices and other legally required responses would work without promising remote deletion of copies outside our control.

## 2. Copyright, licenses and responsibility

Copyright in instructional content may belong to the instructor, an employer/university, a publisher or another contributor. Ownership of a file does not necessarily include the right to reproduce or distribute the underlying work. Educational use or a license to stream material does not automatically permit permanent downloads. Student-created material can also contain third-party content or identifiable participants.

Proposed responsibility allocation for counsel review (not a determination of legal liability):

| Party | Expected responsibility |
| --- | --- |
| Teacher or authorized institution | Upload and license only material they are permitted to use; authorize permanent student copies only where they have sufficient rights, consents and institutional authority. |
| Student | Use licensed materials within their permitted scope; respect others' privacy and intellectual property; avoid unauthorized redistribution. |
| ClipResponse | Enforce applicable permissions and privacy boundaries; provide accurate notices and reasonable security; honor applicable contracts and legal obligations; operate copyright complaint and incident processes. |

A teacher's affirmative acknowledgment can document an authorization and create contractual obligations if validly accepted. It cannot confer rights the teacher does not hold, eliminate platform liability, bind a university without actual authority, waive statutory duties, or prevent a third party from bringing a claim. Any indemnity is subject to enforceability, scope, financial ability to satisfy claims and the applicable agreement. Do not require a university employee to purport to indemnify on behalf of the institution without appropriate authority.

### Draft teacher opt-in (not approved wording)

> **Allow students to save instructional content**
>
> Students may download and permanently retain permitted instructional materials for personal educational use, including after leaving this class. Turning this setting off prevents future authorized instructional-content exports but does not remove copies already legitimately obtained.
>
> By enabling this setting, you confirm that you have the rights, licenses, consents and institutional authority necessary to permit this use. Do not enable downloads for material subject to conflicting copyright, privacy, contractual or institutional restrictions.

Student access to their own eligible work and returned feedback is separate from this instructional-content permission.

Counsel to decide whether affirmative acceptance of separate terms, per-material exclusions, an institutional override, renewed consent when restricted material is added, or a stronger license grant is necessary. Until resolved, the class-level toggle should not override rights restrictions; if a class mixes restricted and unrestricted material and cannot exclude the former reliably, leave instructional exports disabled.

### Draft student notice (not approved wording)

> Your export is a personal learning archive. You may retain and use instructional materials and confidential feedback only as authorized and permitted by applicable law. Downloading a copy does not transfer copyright. Do not sell, publicly post or redistribute material belonging to others without appropriate permission. These conditions do not restrict your existing legal rights in your own original work or other rights provided by law.

Explain the original-account requirement, offline limitations, file backup responsibilities, lack of cloud restoration, potential service closure and the fact that previously exported content may not reflect later corrections. Do not promise perpetual service availability.

### Terms-of-service drafting instructions

Ask counsel to draft narrowly scoped teacher representations and warranties, necessary nonexclusive platform licenses (hosting, playback, processing, authorized export and applicable retention), student rights/responsibilities, and any defensible indemnity for breaches of rights representations. Determine appropriate limitations of liability, exceptions, governing law, dispute handling, consumer protections, and whether separate institutional agreements supersede individual terms. The platform's ordinary service license should not be an unnecessary ownership transfer or permission for advertising or AI training.

## 3. FERPA, educational records and privacy

Review FERPA (20 USC 1232g; 34 CFR Part 99), especially sections 99.10–99.12, 99.30–99.33, and relevant institutional obligations. FERPA generally governs covered educational agencies and institutions; where a vendor receives records under the school-official exception, institutional control, legitimate educational interests and use/redisclosure limitations are relevant. Direct payment by students does not by itself resolve applicability or contractual duties.

Eligible students generally have inspection/review rights, not an unconditional right to a complete downloadable course. Copies or alternative access are required in some circumstances. Establish a separate lawful records-access process, including for former students, and do not make a required records-access mechanism dependent on paid enrollment. Preserve records subject to an outstanding applicable access request or legal hold; ordinary retention cleanup must respect these requirements.

### Proposed export boundaries

| Content | Default treatment |
| --- | --- |
| Published class/unit/item structure | Include only the student's authorized projection; minimize unrelated personal information. |
| Student's own video/text responses and comments | Include eligible records, with review for co-participants, embedded third-party material and confidential information. |
| Returned personal grades, feedback and timestamped evaluations | Include where lawfully disclosable to that student; exclude unpublished/private teacher notes and information about others. |
| Teacher instructional videos, text and attachments | Include only with valid permission and applicable restrictions satisfied. |
| Quiz material | Include student's own results as appropriate; exclude reusable questions, answer keys and hidden assessment data by default. Review whether separate record-access requests require disclosure. |
| Other students' submissions, comments, grades, identities or class roster | Exclude by default, even if visible in a live public lesson thread. |
| Group recordings, guest videos and mixed-person records | Exclude or provide approved/redacted copies unless the institution determines a lawful basis for inclusion. |

The app must not infer permission for permanent retention from ordinary classroom playback access. Teacher consent is not a substitute for required student, participant or institutional consent. In ASL recordings, faces and other identifying information may be inherent to the educational content; review image, voice, publicity, recording consent and accessibility issues, not just names and email addresses. Avoid biometric identification or secondary uses unless separately authorized and legally reviewed.

Counsel to assess FERPA applicability by deployment model, school-official agreements/direct control, redisclosure, amendment and access requests, state student-privacy laws, breach notification, record retention and deletion, handling of minors (including COPPA where applicable), and international privacy requirements if expansion occurs. Determine institutional instructions for correcting or notifying users about inaccurate, private or unlawful content in copies that cannot be remotely recalled.

## 4. Technical safeguards and limits (proposed, not implemented)

- Use server-authorized export manifests; include only authorized logical usages and permitted metadata, not all objects from a class or a shared media store. Recheck authorization while acquiring media or use a narrowly scoped, short-lived server-authorized snapshot grant with clearly defined revocation behavior for unfinished exports. Fail closed on incomplete/ambiguous authorization.
- Separate normal live-access caches from durable exports, even when both share the same physical media bytes. Shared fingerprints must not reveal other users' media or confer authorization. Prevent cross-account access; preserve existing live revocation and retention rules.
- An account ID in editable archive JSON is not a trustworthy ownership check. A server-signed manifest could bind ownership, content digests, snapshot ID/time and format. Validate archive integrity, identity and manifest on import. A signature does not encrypt media or prevent copying.
- A plain ZIP with videos and JSON can be extracted without logging in. Login checks protect normal ClipResponse viewing only. Account-bound encryption with reviewed key management could reduce casual sharing, but cannot guarantee that an authorized viewer cannot screen-record, extract or redistribute content. Do not claim DRM or copy-proof protection. Counsel/institutions should decide whether encryption, device protection or stronger controls are necessary. Decide key recovery and long-term portability explicitly; do not invent a guarantee of access after account deletion or service closure.
- Protect archives on shared devices, isolate signed-in accounts, provide local deletion/sign-out behavior, and warn about backing up personal educational records. Validate imported files and protect against malicious archive content, oversized expansion, path traversal and unsafe HTML.
- Reuse the read-only Studio interface. Stream large exports locally when feasible; do not require cloud storage of completed exports. No new class queries or R2 requests when viewing an already imported archive. Account authentication/key retrieval may still require a connection depending on the approved design.
- Test denial of exports after revocation, draft filtering, mixed-person records, teacher opt-in/off, cross-account imports, tampered manifests, partial downloads and preservation of authorized completed archives after source deletion. Avoid claiming these controls exist before implementation and verification.

## 5. Evidence of consent and operational accountability

Consider a minimal, protected, server-side audit record of teacher authorization events and authorized export requests. Record the actor/account, class identifier, permission value/change, server time, accepted notice/terms version, and a manifest identifier/hash where proportionate. Differentiate a grant issued from a download known to have completed; a grant or manifest hash alone does not prove that the recipient received all bytes or that the content was lawful. Record both enabling and disabling the setting.

Audit records should survive class deletion only for a documented, proportionate, legally reviewed retention period. Restrict access, avoid collecting content or excessive identifiers in logs, handle deletion and legal holds, and retain the corresponding terms versions securely. Counsel to decide what evidence is required, what should be retained, and for how long. No new audit storage is mandated by this draft.

## 6. DMCA and copyright complaint handling

Ask counsel to evaluate eligibility for the conditional safe harbors in 17 USC 512, including the specific hosting/export functions and applicable knowledge, financial benefit/control and response requirements. Teacher warranties do not replace the platform's own duties.

If appropriate, register and maintain a designated agent with the US Copyright Office, publish contact information, adopt and reasonably implement a repeat-infringer policy, accommodate applicable standard technical measures, and establish notice, counter-notice, restoration and evidence-preservation workflows. Define who handles notices and legal process and how to disable future online access/exports when required. Do not claim that safe harbor is automatic or that takedown can erase copies already held by students.

## 7. Other legal workstreams for counsel

- **Institutional contracts and data processing:** establish who controls education records, the purposes of processing, authorized roles, data location/subprocessors (including cloud hosting), security and incident duties, retention/return/deletion, rights requests, audit obligations, and which party can approve instructional export. Resolve conflicts between institution policy and teacher preferences before enabling downloads.
- **Privacy policy:** accurately describe video, audio, comments, evaluations, account data, offline storage, archives, payment processors and service providers; document retention, access, deletion, and lawful disclosures. Review analytics/AI use and prohibit unapproved secondary use of education records.
- **Security and incident response:** review reasonable access controls, private media delivery, account recovery, shared devices, deduplication isolation, encryption in transit/at rest, incident reporting and legal preservation. Avoid publishing operational secrets.
- **Accessibility:** review ADA and Section 504 as applicable, including public university procurement requirements, accessible playback, keyboard navigation, accessible export/import, accommodation requests and appropriate alternatives for video-centric ASL content. Evaluate WCAG obligations and current deadlines for each institution; do not assume an archive exception applies.
- **Commercial terms:** review student pricing, payment disclosures, refund and cancellation rules, enrollment/removal and retention notices, service discontinuation, taxes and applicable consumer law. Consider suitable insurance and entity/contract structure.
- **Expansion:** assess minors, parental authority, jurisdiction-specific student privacy, international transfers and privacy laws before expanding beyond the initial deployment context.

## 8. Decisions requested from counsel before launch

- [ ] Is permanent point-in-time retention without ongoing class authorization acceptable under the intended institutional and copyright arrangements?
- [ ] What rights grant and acknowledgment must a teacher or institution provide? Can teacher indemnification be used, and against whom?
- [ ] Is a default-OFF class-level permission sufficient, or must we support institutional/per-content exclusions or additional consent?
- [ ] What student work, feedback, assessment results and group/third-party material can be included by default? What independent records-access route is required?
- [ ] Does account-bound viewing suffice, or is encryption/stronger access control required? How should deletion, account recovery and service closure affect portability?
- [ ] How should we address permission revocation during an export, subsequent corrections, legal takedowns and court orders when local copies cannot be recalled?
- [ ] What audit evidence and retention period are proportionate? How should outstanding records requests and legal holds suspend deletion?
- [ ] Which agreements, privacy notices, teacher/student terms, DMCA procedures and accessibility/security requirements must be completed before rollout?
- [ ] What jurisdiction-specific obligations or institutional exceptions remain, and which policies require technical enforcement rather than user acknowledgment?

Counsel's approved conclusions should be reflected in the canonical business rules, a technical specification, the relevant agreements and testable acceptance criteria before shipping. Keep privileged review notes outside this repository.

## 9. Primary US reference material

These are starting points for review, not an exhaustive legal analysis.

- US Department of Education: [FERPA regulations (34 CFR Part 99)](https://studentprivacy.ed.gov/ferpa), including student access, disclosure and redisclosure rules.
- US Department of Education: [Who is a school official under FERPA?](https://studentprivacy.ed.gov/faq/who-school-official-under-ferpa)
- US Copyright Office: [Copyright ownership and transfer (17 USC Chapter 2)](https://www.copyright.gov/title17/92chap2.html)
- US Copyright Office: [Section 512 safe harbors and notice-and-takedown](https://www.copyright.gov/512/)
- US Copyright Office: [DMCA designated agent directory](https://www.copyright.gov/dmca-directory/)
- US Department of Justice: [ADA Title II web and mobile accessibility rule](https://www.ada.gov/resources/2024-03-08-web-rule/)

No actual university agreement, instructor employment contract, existing Terms of Service, or privacy policy has been legally reviewed for this draft. Counsel must validate applicability, wording and current law before adoption.
