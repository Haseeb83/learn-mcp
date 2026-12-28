import { env } from "cloudflare:workers";

// Notes live in Workers KV, never in the Worker's memory: Cloudflare runs many
// copies of this Worker, and the next call may reach a copy that never saw the
// last one (book lesson 17.4). Every copy reads the same KV namespace.

export type Note = { id: string; title: string; body: string; tags: string[]; createdAt: string };
export type NoteSummary = Omit<Note, "body">;

// Stored on each KV key, so list_notes can show titles and tags without reading
// every note. KV allows 1,024 bytes of metadata, which 100 characters of title
// and five short tags fit in.
type NoteMetadata = { title: string; tags: string[]; createdAt: string };

const KEY_PREFIX = "note:";

// KV lists keys in order, so an ID that starts with the time left until the
// latest possible date sorts the newest note first. 11 base-36 digits, a dash,
// then 8 random hex digits so two notes made in the same millisecond differ.
const MAX_TIME = 8_640_000_000_000_000;
export const NOTE_ID_PATTERN = /^[0-9a-z]{11}-[0-9a-f]{8}$/;

function newNoteId(now: number): string {
	const timeLeft = (MAX_TIME - now).toString(36).padStart(11, "0");
	return `${timeLeft}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function createNote(title: string, body: string, tags: string[]): Promise<Note> {
	const now = Date.now();
	const note: Note = { id: newNoteId(now), title, body, tags, createdAt: new Date(now).toISOString() };
	const metadata: NoteMetadata = { title, tags, createdAt: note.createdAt };
	await env.NOTES.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata });
	return note;
}

export async function getNote(id: string): Promise<Note | null> {
	const note = await env.NOTES.get<Note>(KEY_PREFIX + id, "json");
	return note ? { ...note, tags: note.tags ?? [] } : null;
}

// With a tag, the filter runs on one page of keys, so a page can hold fewer
// than `limit` notes even when more match further on. The cursor still moves
// forward, so following nextCursor never skips a note.
export async function listNotes(
	limit: number,
	cursor?: string,
	tag?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const page = await env.NOTES.list<NoteMetadata>({ prefix: KEY_PREFIX, limit, cursor });
	const notes = page.keys
		.map((key) => ({
			id: key.name.slice(KEY_PREFIX.length),
			title: key.metadata?.title ?? "(untitled)",
			tags: key.metadata?.tags ?? [],
			createdAt: key.metadata?.createdAt ?? "",
		}))
		.filter((note) => !tag || note.tags.includes(tag));
	return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(id: string): Promise<boolean> {
	const key = KEY_PREFIX + id;
	if ((await env.NOTES.get(key)) === null) {
		return false;
	}
	await env.NOTES.delete(key);
	return true;
}
