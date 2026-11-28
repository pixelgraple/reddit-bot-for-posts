# Writing in your own voice

You can draft with an empty reference. Filling in even a little is strongly recommended if you want personal and opinion replies to sound more like you. Start with one view and why you hold it, one sample reply, and one thing you want the model to avoid claiming. You can add them in **Questions & answers** or use the [blank reference sheet](../reference-template.md).

## How the reference works

The extension stores your notes and question-and-answer entries in your browser. When you ask for a reply, it breaks longer material into passages, uses a local embedding model to search for relevant passages, and sends selected passages along with the post and your writing settings to the local writing model.

Your answers provide context at draft time. If the reference is large, the model may see only part of it on a particular request. It can still miss nuance, misinterpret a note, invent something, or produce a generic reply. Open **See the context used**, then read the result before posting.

## 1. Start with what is actually true

In **Your reference**, add a few facts and views that you are happy for the assistant to use. Good starting points include:

- What matters to you and why.
- Topics you care about, including where you are undecided or have changed your mind.
- Experiences you have actually had and are comfortable sharing.
- Things you enjoy, dislike, or approach differently from other people.
- How you treat people when you agree, disagree, or do not know what to say.
- Personal information, claims, or phrases you never want it to use.

You do not need to fill in everything. Leave out a subject if it feels too private, and avoid including someone else's private details without their permission. The browser stores your reference locally but does not encrypt it inside the extension.

## 2. Add questions and your answers

Open **Your reference → Questions & answers**. Enter one question, answer it the way you actually would, and click **Add question & answer**. Repeat for as many questions as you like. You can edit or delete them later.

Questions can be about broad values, specific topics, or how you communicate. These are **fictional examples**, not suggestions about your beliefs:

> **Question:** How do I respond when someone is having a difficult day?
>
> **Answer:** I usually start by listening. I do not assume I know what they need. If they want ideas, I offer one small suggestion and make it clear they can ignore it.

> **Question:** What is my view on people changing their minds?
>
> **Answer:** I think changing your mind can be a sign of paying attention. I would rather explain why I changed my view than pretend I was certain all along.

The question helps search find the right topic; the answer gives the model your perspective and wording. Specific answers are generally more useful than a list of adjectives. “I prefer honest, gentle replies, and I usually ask a question before giving advice” gives more direction than “I am nice.”

You can include a real reply you wrote yourself as an answer. Add enough context for the model to understand when that reply makes sense. If a view changes, edit or delete the old entry so conflicting answers are not retrieved together.

Questions are saved when you click **Add question & answer** or **Save changes**. An unfinished entry is also kept locally as a draft while you type. The first reply after adding or editing entries may take longer while their search information is prepared.

## 3. Add longer notes if you want

The **A little about you** box is useful for background that does not fit a single question. You can type into it or import a plain text or Markdown file. Use headings to group topics:

```markdown
# About me
I prefer to explain what I have learned without claiming to be an expert.

# My views
I care about being fair to people even when I disagree with them.

# How I write
I use short paragraphs, everyday words, and the occasional light joke.

# Never claim
Do not invent experiences, medical details, relationships, or facts about me.
```

Again, replace the example with your actual views. Click **Save and index my reference** after editing notes. Large files can take time to index. Questions work on their own if you do not want a separate notes file.

The included `reference-template.md` is a blank starting point. It is not your personal reference, and it should not be filled with private material and committed to GitHub.

## 4. Set reusable writing guidance

On **Test a reply**, expand **Writing style**. Use **Always apply** to guide personal and opinion drafts, including drafts with an empty reference. Technical replies use the post and your length, creativity, and spelling settings.

For example, adapt a note such as this to your own style:

```text
Use plain language and short paragraphs. Be warm but direct. If I have not
described an experience or belief, do not invent one. Do not reveal names or
private details. If I am unsure about a topic, say so instead of acting certain.
```

Set a **target length**, **creativity**, **spelling and punctuation**, and **reference space** that feel right. Lower creativity tends to be steadier; a larger reference space can use more memory and take longer. The reply length is limited to 30–300 words, and the writing model can be changed under **Advanced settings**.

## 5. Test, inspect, and refine

1. Paste a representative post or question into **Test a reply** and select **Generate a reply**. This is a private draft; the test does not submit it to Reddit.
2. Read it aloud or compare it with something you wrote. Does it express your real view? Is the tone right? Does it include anything you did not say?
3. Expand **See the context used**. If an important answer is missing, make that question more specific, add context, increase the reference space within your hardware limits, or put a recurring instruction in **Always apply**.
4. Edit the answer or notes and try again. Correct inaccurate or outdated material rather than adding conflicting statements.
5. Keep revising until the draft reflects what you actually want to say. Edit the final reply before sharing it whenever needed.

Changing the reference influences **future** drafts. Already saved drafts and already queued replies keep their saved text; review or edit them separately.

## 6. Back up your work

On **Your reference**, use **Export text backup** for your notes and **Export questions** for question-and-answer entries. These are separate downloads. Keep them somewhere private. To move questions into another profile, use **Import questions**; it adds entries and skips exact duplicates. Imported notes use **Import text file** and then **Save and index my reference**.

Backups, saved drafts, and browser data can contain sensitive personal information. Do not commit them to a public repository or send them to someone unless you intend to share them. See [Privacy and storage](PRIVACY.md).
