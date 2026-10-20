import { redirect } from "next/navigation";

export default async function Contact({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/people/${(await params).id}`);
}
