package nl.bvdm.rukoo

/** Keeps an unexpected exception as the cause so a failed suspend call is easy to diagnose. */
internal inline fun <reified E : Throwable> expectFailure(block: () -> Unit): E {
    try {
        block()
    } catch (error: Throwable) {
        if (error is E) return error
        throw AssertionError("Expected ${E::class.simpleName}, got ${error.javaClass.simpleName}", error)
    }
    throw AssertionError("Expected ${E::class.simpleName}")
}
