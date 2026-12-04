# SPDX-License-Identifier: GPL-3.0-or-later
# Nautilus opens executable text as documents. This Linux entry point only
# locates its own workspace and delegates to the shared Python launcher.
.globl _start
.section .text
_start:
    mov (%rsp), %rax
    lea 16(%rsp,%rax,8), %r12            # inherited environment
    lea self(%rip), %rdi
    lea executable(%rip), %rsi
    mov $4096, %edx
    mov $89, %eax                       # readlink
    syscall
    test %rax, %rax
    jle failed
    cmp $4096, %rax
    jae failed
    movb $0, (%rsi,%rax)
    lea shell(%rip), %rdi
    lea arguments(%rip), %rsi
    mov %r12, %rdx
    mov $59, %eax                       # execve
    syscall
failed:
    mov $127, %edi
    mov $60, %eax                       # exit
    syscall

.section .rodata
self: .asciz "/proc/self/exe"
shell: .asciz "/bin/sh"
option: .asciz "-c"
command: .asciz "exec /usr/bin/python3 \"${1%/*}/.studio/tools/launcher.py\" --desktop"
name: .asciz "Start Mia"
owner: .asciz "Mia workspace shortcut v1"
arguments: .quad shell, option, command, name, executable, 0
.section .bss
.lcomm executable, 4097
.section .note.GNU-stack,"",@progbits
