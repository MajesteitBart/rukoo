package nl.bvdm.rukoo.core

import java.io.File
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import nl.bvdm.rukoo.R
import org.w3c.dom.Element
import org.w3c.dom.NodeList

/** Reads the same resources as the app and tracks duplicate keys for the translation tests. */
open class TestCatalog(dir: String, file: String) : AppStrings {
    val strings = mutableMapOf<String, String>()
    val plurals = mutableMapOf<String, Map<String, String>>()
    val duplicates = mutableListOf<String>()
    val names: Set<String> get() = strings.keys + plurals.keys
    override val locale = if (dir == "values") Locale.ENGLISH else Locale.forLanguageTag(dir.removePrefix("values-"))
    init {
        val path = listOf("src/main/res", "app/src/main/res").map { File(it, "$dir/$file") }.first { it.isFile }
        val seen = mutableSetOf<String>()
        for (resource in DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(path).documentElement.childNodes.elements()) {
            val name = resource.getAttribute("name")
            if (!seen.add(name)) duplicates += name
            when (resource.tagName) {
                "string" -> strings[name] = resource.textContent
                "plurals" -> plurals[name] = buildMap {
                    for (item in resource.getElementsByTagName("item").elements()) if (put(item.getAttribute("quantity"), item.textContent) != null) duplicates += "$name/${item.getAttribute("quantity")}"
                }
            }
        }
    }
    private fun NodeList.elements() = (0 until length).mapNotNull { item(it) as? Element }
    private fun format(pattern: String, args: Array<out Any>): String {
        val text = pattern.replace("\'", "'").replace("\\\"", "\"").replace("\\\\", "\\")
        return if (args.isEmpty()) text else String.format(locale, text, *args)
    }
    override fun get(id: Int, vararg args: Any) = format(strings.getValue(stringNames.getValue(id)), args)
    override fun plural(id: Int, count: Int, vararg args: Any): String {
        val forms = plurals.getValue(pluralNames.getValue(id))
        return format(forms[if (count == 1) "one" else "other"] ?: forms.getValue("other"), args)
    }
    private companion object {
        val stringNames = R.string::class.java.fields.associate { it.getInt(null) to it.name }
        val pluralNames = R.plurals::class.java.fields.associate { it.getInt(null) to it.name }
    }
}
