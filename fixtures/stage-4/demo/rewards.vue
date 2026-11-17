<template>
  <input v-model="form.sign_date" />
  <input v-model="form.token" />
  <input v-model="form.status_query" />
  <section>
    <h2>{{ reward.prize_name }}</h2>
    <p>{{ reward.points }}</p>
    <span v-for="item in reward.items" :key="item.id">{{ item.id }}</span>
    <p>{{ reward.status }}</p>
    <p>{{ reward.note }}</p>
    <p>{{ reward.userId }}</p>
  </section>
</template>
<script setup>
const form = { sign_date: "", token: "", status_query: "" };
const reward = { prize_name: "", points: 0, items: [], status: "new", note: null, userId: "" };
</script>
