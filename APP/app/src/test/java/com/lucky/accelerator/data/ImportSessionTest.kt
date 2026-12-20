package com.lucky.accelerator.data

import kotlinx.coroutines.CancellationException
import org.junit.Assert.*
import org.junit.Test

class ImportSessionTest {
    @Test fun cancelledSessionNeverCommits() {
        val session = ImportSession()
        assertTrue(session.cancel())
        var saved = false
        try { session.commit { saved = true }; fail("Cancelled session committed") }
        catch (_: CancellationException) { }
        assertFalse(saved)
    }
    @Test fun committingSaveCompletesBeforeCancellation() {
        val session = ImportSession()
        assertEquals(42, session.commit { 42 })
        assertFalse(session.cancel())
    }
}
