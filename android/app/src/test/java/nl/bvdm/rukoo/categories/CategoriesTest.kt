package nl.bvdm.rukoo.categories

import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.AccountHttp
import nl.bvdm.rukoo.account.AccountService
import nl.bvdm.rukoo.account.PlainSecrets
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.jsonObjectOf
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.mail.model.Address
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

class CategoriesTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val opened = mutableListOf<AccountService>()
    private val categories = mutableListOf<Categories>()
    @After fun tearDown() {
        categories.forEach { it.close() }
        opened.forEach { it.close() }
        scope.cancel()
    }
    private object Presets : CategoryTexts {
        private val names = mapOf("needs-you" to "Needs you", "to-read" to "To read", "money" to "Money", "updates" to "Updates", "promotions" to "Promotions")
        override fun presetName(id: String) = names.getValue(id)
        override fun presetDescription(id: String) = "About $id"
    }
    private class FakeMail(var inbox: List<MessageSummary>) : CategoryMail {
        val account = Account("acc1", AccountType.IMAP, "other", AuthKind.PASSWORD, "me@work.example", "Me")
        override val accounts get() = listOf(account)
        override suspend fun inboxes() = listOf(account to inbox)
        override fun writtenTo() = emptySet<String>()
        override val changes = MutableSharedFlow<Unit>()
    }
    private class FakeJev(val answer: suspend (MessageSummary, List<Category>) -> JevAnswer) : JevApi {
        override val model = "jev-test"
        val calls = java.util.concurrent.CopyOnWriteArrayList<Pair<String, String>>()
        override suspend fun classify(key: String, m: MessageSummary, categories: List<Category>, toMe: Boolean): JevAnswer {
            calls += key to m.subject
            return answer(m, categories)
        }
    }
    private inner class Setup(messages: List<MessageSummary>, jev: JevApi) {
        val dir: File = tmp.newFolder()
        val account = AccountService(dir, PlainSecrets, "", "desk", AccountHttp { _, _, _, _, _, _ -> null }, scope, devHosts = true, platform = "linux",
            clock = Clock.System, pushAfterMs = 60_000).also { opened += it }
        val mail = FakeMail(messages)
        val cats = Categories(account, mail, PlainSecrets, dir, jev, Presets, scope, sortAfterMs = 60_000).also { categories += it }
        val acc get() = mail.account
        fun stored(m: MessageSummary) = account.get("classification", cats.key(acc, m)) as? JsonObject
        fun field(m: MessageSummary, key: String) = stored(m)?.get(key)?.jsonPrimitive?.content
    }
    private fun setup(messages: List<MessageSummary> = inbox(), jev: JevApi = FakeJev { _, _ -> throw JevError("network") }) = Setup(messages, jev)
    private fun msg(uid: Int, from: Address, subject: String, date: Long, to: List<Address> = listOf(Address("", "me@work.example")), signals: MailSignals? = MailSignals()) =
        MessageSummary(id = "acc1:INBOX:$uid", accountId = "acc1", folder = "INBOX", role = FolderRole.INBOX, uid = uid.toLong(), messageId = "<$uid@x>",
            from = from, to = to, subject = subject, date = date, signals = signals)
    private fun inbox() = listOf(msg(1, Address("Sanne de Vries", "sanne@studio.example"), "Can you sign this?", 3),
        msg(2, Address("Shop", "news@shop.example"), "Sale", 2, signals = MailSignals(list = true)), msg(3, Address("App", "noreply@app.example"), "New login", 1))
    private fun fails(code: String, block: () -> Unit) = assertEquals(code, expectFailure<CategoryException> { block() }.code)
    @Test fun `categories turn on with the five, and a correction beats a sender rule, which beats the stored category`() {
        val s = setup()
        val (a, b, c) = s.mail.inbox
        assertNull(s.cats.of(s.acc, a))
        s.account.put("classification", s.cats.key(s.acc, a), jsonObjectOf("category" to "money", "source" to "jev"), ifAbsent = true)
        val state = s.cats.setEnabled(true)
        assertEquals(listOf("needs-you", "to-read", "money", "updates", "promotions"), state.categories.map { it.id })
        assertEquals("Needs you" to "to-read", state.categories[0].name to state.unsure)
        assertEquals(listOf("money", "promotions", "updates"), listOf(a, b, c).map { s.cats.of(s.acc, it) })
        s.account.put("sender", "sanne@studio.example", jsonObjectOf("category" to "to-read"))
        assertEquals("to-read", s.cats.of(s.acc, a))
        s.cats.move(listOf(a), "updates")
        assertEquals("updates", s.cats.of(s.acc, a))
        s.cats.removeCategory("updates")
        assertEquals("to-read", s.cats.of(s.acc, a))
        s.cats.move(listOf(b), "to-read", sender = true)
        assertEquals("to-read", (s.account.get("sender", "news@shop.example") as JsonObject)["category"]?.jsonPrimitive?.content)
        val later = msg(9, Address("Shop", "News@Shop.example"), "More", 9, to = emptyList(), signals = MailSignals(list = true))
        assertEquals("to-read", s.cats.of(s.acc, later))
    }
    @Test fun `sorting stores the rules once, and categories are edited within limits`() = runBlocking<Unit> {
        val s = setup()
        s.cats.setEnabled(true)
        s.cats.sort()
        assertEquals(3, s.account.list("classification").size)
        assertEquals("needs-you" to "rules", s.field(s.mail.inbox[0], "category") to s.field(s.mail.inbox[0], "source"))
        assertEquals("nothing left to sort", 0, s.cats.sort())
        s.cats.move(listOf(s.mail.inbox[2]), "money")
        s.mail.inbox = s.mail.inbox.map { if (it.uid == 1L) it.copy(vip = true) else it }
        assertEquals(2, s.cats.sortAgain())
        fails("need_name") { s.cats.saveCategory(name = TextEdit.To("  ")) }
        val kids = s.cats.saveCategory(name = TextEdit.To("Kids"), description = TextEdit.To("School"), color = "#4a7dff", inbox = false).categories.first { it.name == "Kids" }
        assertEquals(5, kids.order)
        for ((edit, label) in listOf(TextEdit.To("Finance") to "Finance", TextEdit.Reset to "Money"))
            assertEquals(label, s.cats.saveCategory("money", name = edit).categories.single { it.id == "money" }.name)
        assertEquals(kids.id, s.cats.reorder(listOf(kids.id, "needs-you", "to-read", "money", "updates", "promotions")).categories[0].id)
        fails("invalid") { s.cats.reorder(listOf("needs-you")) }
        assertEquals(1, s.cats.lookup(listOf(s.acc), s.mail.inbox).hiddenCategories.size)
        s.cats.setUnsure(kids.id)
        assertTrue(s.cats.removeCategory(kids.id).unsure != kids.id)
        for (i in s.cats.state.value.categories.size until 12) s.cats.saveCategory(name = TextEdit.To("C$i"))
        fails("too_many") { s.cats.saveCategory(name = TextEdit.To("One more")) }
        s.cats.setEnabled(false)
        assertEquals(CategoryLookup.NONE, s.cats.lookup(listOf(s.acc), s.mail.inbox))
    }
    @Test fun `Jev sorts the uncertain mail, and a refused key pauses it until a new key`() = runBlocking<Unit> {
        var failing: String? = null
        val fake = FakeJev { m, _ -> failing?.let { throw JevError(it) }
            if (m.subject == "Can you sign this?") JevAnswer("money", 0.9, "jev-test") else JevAnswer("promotions", 0.3, "jev-test")
        }
        val msgs = inbox().mapIndexed { i, m -> if (i == 1) m.copy(from = Address("Shop", "hello@shop.example")) else m } +
            msg(4, Address("Club", "board@club.example"), "Meeting notes", 0, signals = MailSignals(list = true))
        val s = setup(msgs, fake)
        s.cats.setJev(on = true, key = "SECRET")
        s.cats.setEnabled(true)
        val local = File(s.dir, "categories.json").readText()
        assertTrue("the key is stored through the Keystore box", !local.contains("SECRET") && local.contains("plain:"))
        s.cats.sort()
        assertEquals("a strong rule never goes to Jev", listOf("Can you sign this?", "Meeting notes", "Sale"), fake.calls.map { it.second }.sorted())
        assertEquals("SECRET", fake.calls[0].first)
        assertEquals(listOf("money", "jev", "0.9"), listOf("category", "source", "confidence").map { s.field(msgs[0], it) })
        assertEquals("below the confidence line it goes to the unsure category", "to-read", s.field(msgs[1], "category"))
        val t = setup(jev = fake)
        failing = "key"
        t.cats.setJev(on = true, key = "BAD")
        t.cats.setEnabled(true)
        t.cats.sort()
        assertEquals("key", t.cats.state.value.jev.error)
        assertNull("the uncertain email waits for Jev", t.stored(t.mail.inbox[0]))
        failing = null
        t.cats.setJev(key = "NEW")
        t.cats.sort()
        assertEquals("jev", t.field(t.mail.inbox[0], "source"))
        assertNull(t.cats.state.value.jev.error)
    }
}
