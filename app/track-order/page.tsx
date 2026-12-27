import Link from "next/link";

export const metadata = { title: "অর্ডার ট্র্যাক করুন" };

export default function TrackOrderPage() {
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: "48px 20px" }}>
      <h1>অর্ডার ট্র্যাক করুন</h1>
      <p>আপনার অর্ডারের অবস্থা দেখতে অ্যাকাউন্টে সাইন ইন করুন। অর্ডার করার সময় যে মোবাইল নম্বর দিয়েছেন, সেটি দিয়ে সাইন ইন করলে আপনার সব অর্ডার দেখতে পাবেন।</p>
      <p><Link href="/account">আমার অ্যাকাউন্টে যান →</Link></p>
    </main>
  );
}
